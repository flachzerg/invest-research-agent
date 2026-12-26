# Backtest, Incremental Verification & Limitations Report (`docs/backtest.md`)

> Executed reproducibly in an isolated ephemeral PostgreSQL sandbox (`sandboxedExecution: true`, zero mutation on `public` tables or sequences) via `pnpm backtest` ([scripts/run-backtest.ts](../scripts/run-backtest.ts)) covering **6 companies** (`NVDA`, `MSFT`, `META`, `GOOGL`, `TSM`, `OPENAI`) and **8 source types** (`sec_edgar`, `rss`, `podcast`, `youtube`, `hacker_news`, `arxiv`, plus `reddit` / `twitter_x` snapshot adapters). Raw structured output is archived in [data/backtest-results.json](../data/backtest-results.json).

---

## 1. Incremental Update Before / After Comparison

Two consecutive ingestion runs were executed against a freshly migrated PostgreSQL 16 schema (`001_init.sql` → `002_seed.sql` → `003_seed_sources_v2.sql`):

| Metric | Run #1 (`full`, baseline) | Run #2 (`incremental`, delta) | Observation |
| :--- | ---: | ---: | :--- |
| Status | `partial_success` | `partial_success` | Transient upstream 503/429/timeouts isolated cleanly without aborting healthy sources |
| `items_fetched` | 304 | 392 | Recovered previously timed-out feeds (Dwarkesh Podcast, MSFT Blog, HN TSM/OPENAI, arXiv) |
| `items_inserted` | 302 | 114 | Only genuinely unseen items inserted |
| `items_deduped` | 2 | **278** | 100% deduplication via `content_hash` + SEC `(source_id, external_id)` key |
| `chunks_created` | 1,800 | 15,791 | Offset-exact paragraphs (`body_text.slice(char_start, char_end) === quote_text`) |
| `financial_metrics` total in DB* | 305 | 305 (0 duplicates) | Natural-key UPSERT with official SEC XBRL priority protection (`us-gaap:*` never overwritten by `yahoo-finance:*`) |
| `people_timeline` total in DB* | 20 | 20 (0 duplicates) | Idempotent SEC Form 8-K Item 5.02 leadership events (named executives deduplicated against placeholders) |

*\*Note: `ingest_runs` persists `items_fetched`, `items_inserted`, `items_deduped`, and `chunks_created`; final `financial_metrics` (`305`) and `people_timeline` (`20`) counts are independently verifiable in [data/seed.sql.gz](../data/seed.sql.gz) and [data/backtest-results.json](../data/backtest-results.json).*

### Corpus Distribution After Incremental Sync

| Source Type | Credibility Tier | `raw_items` | `evidence_chunks` | Notes |
| :--- | :---: | ---: | ---: | :--- |
| `sec_edgar` | Tier 1 | 100 | 100 | 100 filings, 305 financial metrics (8 `us-gaap:*`, 3 SEC `derived:*`, 210 `yahoo-finance:*`, 84 `derived-yahoo-finance:*`), 20 Form 8-K Item 5.02 events |
| `rss` (Official Blogs) | Tier 2 | 78 | 1,799 | NVIDIA, OpenAI, Microsoft, Google DeepMind official feeds |
| `podcast` | Tier 2 | 20 | 14,922 | Dwarkesh Podcast full-length transcripts |
| `youtube` | Tier 2 | 60 | 260 | Explicit `official: true` company channels + tech interview channels (`max(published, updated, transcriptAvailableAt)`) |
| `arxiv` | Tier 2 | 32 | 153 | AI/semiconductor research preprints (`published_at = max(published, updated)`) |
| `hacker_news` | Tier 4 | 126 | 357 | Developer & community discussions (confidence hard-clamped `<= 0.45` alone) |
| `twitter_x` / `reddit` | Tier 3 / 4 | 0 | 0 | Live endpoints rate-limited/login-gated; adapters transparently report missing snapshots rather than fabricating data |

| Company | Public | `evidence_chunks` | `financial_metrics` | `people_timeline` |
| :--- | :---: | ---: | ---: | ---: |
| `NVDA` | Yes | 2,271 | 74 | 7 |
| `MSFT` | Yes | 2,103 | 63 | 5 |
| `META` | Yes | 3,223 | 56 | 4 |
| `GOOGL` | Yes | 2,634 | 56 | 4 |
| `TSM` | Yes | 2,578 | 56 | 0 |
| `OPENAI` | **No** | 4,782 | **0** *(explicit data gap)* | 0 |

---

## 2. Four-Week Historical Replay (Single-Source vs Multi-Source Aggregation)

We replayed four weekly historical cutoffs (`2026-12-04`, `2026-12-11`, `2026-12-18`, `2026-12-25`) across all 6 companies inside an isolated sandbox schema, executing all four deterministic SQL signal detectors strictly under `published_at <= as_of_date` and `disclosed_at <= as_of_date`.

| Replay Cutoff (`as_of_date`) | Total Signals | Single-Source (`indep = 1`) | Multi-Source (`indep >= 2`) | Multi-Source-Type (`types >= 2`) | Avg Confidence (Single) | Avg Confidence (Multi) | Signal Breakdown (`spike` / `people` / `sent` / `tone`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `2026-12-04` | 11 | 8 | 3 | 3 | 0.675 | 0.950 | 1 / 6 / 1 / 3 |
| `2026-12-11` | 11 | 6 | 5 | 4 | 0.683 | 0.850 | 1 / 6 / 1 / 3 |
| `2026-12-18` | 11 | 3 | 8 | 5 | 0.783 | 0.763 | 3 / 4 / 2 / 2 |
| `2026-12-25` | 11 | 2 | 9 | 9 | 0.650 | 0.828 | 4 / 5 / 1 / 1 |
| **4-Week Weighted Total** | **44** | **19 (43.2%)** | **25 (56.8%)** | **21 (47.7%)** | **0.692** | **0.826** | **9 / 21 / 5 / 9** |

### Detector Behavior Analysis: Single-Source vs Multi-Source Diversity

1. **Formulaic Confidence Calibration (Not Predictive Proof Alone)**:
   - Because `computeSignalConfidence` adds `+0.10` per additional distinct source type (capped at `0.95`, and hard-capped at `<= 0.45` for Tier-4-only signals), multi-source aggregated signals exhibit a higher weighted mean confidence (`0.826` vs `0.692`). This measures **source diversity coverage**, not standalone out-of-sample predictive accuracy.
2. **Where Multi-Source Aggregation Adds Value vs Where It Over-Aggregates**:
   - **Useful noise damping**: `TSM` `sentiment_shift` on `2026-12-04` (`-0.435`, single-source `arxiv` only, `0.65`) flipped to `+0.232` (`arxiv` + `hacker_news`, `0.75`) by `2026-12-25` as broader samples accumulated — illustrating why single-source lexicon polarity shifts are fragile.
   - **Important limitation (company-level aggregation ≠ same-event semantic confirmation)**: Because `detector.ts` aggregates evidence by `(company_id, time_window)` rather than semantic event clustering, multi-source `evidence_refs` can mix topically distinct mentions of the same company (see Section 4 below for concrete false-positive examples observed in our audit).
3. **All Four Signal Categories Active Under General Thresholds**:
   - Every replay week triggered all 4 signal types naturally under general default thresholds (`spikeRatioThreshold = 2.0`, `sentimentDeltaThreshold = 0.22`, `toneDeltaThreshold = 0.20`), with zero Tier-4-only signals escaping the `<= 0.45` cap.

---

## 3. Point-in-Time Anti-Leakage Backtest (`T1` vs `T2`)

Executed directly on real `NVDA` records inside the isolated backtest sandbox comparing **`T1 = 2026-11-30T23:59:59.999Z`** against **`T2 = 2026-12-25T23:59:59.999Z`**:

| Check Dimension | Measured `T1 = 2026-11-30` | Measured `T2 = 2026-12-25` | T1 / T2 Leakage |
| :--- | :--- | :--- | :---: |
| QTD Revenue (`queryFinancialTrends`, all returned rows checked) | 5 rows, latest **`FY2027-Q2`** (`period_end = 2026-07-26`, `filed_date = 2026-08-26`, `$96.221B`, `FY2027-Q3` absent) | 6 rows, latest **`FY2027-Q3`** (`period_end = 2026-10-25`, `filed_date = 2026-12-09`, `$115.844B`, `FY2027-Q3` present) | **0 / 0** |
| Evidence Pool (`totalDbChunks` / `searchEvidence` top-80 sample) | 1,568 DB chunks / 80 sampled, **0** with `published_at > T1` | 2,263 DB chunks / 80 sampled, **0** with `published_at > T2` | **0 / 0** |
| Leadership Changes (`getPeopleChanges`, checking `disclosed_at` & linked `raw_items.published_at`) | 7 rows (all Jan–Nov 23, 2026), **0** leaked | 7 rows, **0** leaked | **0 / 0** |
| Active Signals (`getSignals`, checking `as_of_date` & `event_window_end`) | 0 signals (all 4 replay cutoffs are in Dec 2026), **0** leaked | 10 NVDA signals across Dec 4–25, **0** leaked | **0 / 0** |
| Context Compiler (`ContextCompiler.compile`) | 12 retained chunks, **0** with `published_at > T1` | 12 retained chunks, **0** with `published_at > T2` | **0 / 0** |
| Verifier Citation Probe (`[ev:1]`, Dec 9 10-Q) | **Blocked** (`invalid_citation`, `citationCoverage = 0`) | **Allowed** (`passed`, `citationCoverage = 1`) | **Pass** |

> **Key Look-Ahead Proof**: `NVDA FY2027-Q3` ended on **`2026-10-25`** (36 days *before* `T1 = 2026-11-30`), yet its SEC Form 10-Q was not filed until **`2026-12-09`** (9 days *after* `T1`). Filtering strictly by `disclosed_at <= :as_of_date` prevented unfiled quarterly earnings from leaking into `T1`.

---

## 4. False Positives, False Negatives & Honest Limitations Post-Mortem

### Observed False Positives (误报)
1. **Cross-Source Same-Company / Different-Event Mixing**:
   - Auditing actual `signals.evidence_refs` revealed concrete cases where company-level aggregation pulled unrelated documents into a signal's reference list:
     - `META` `people_org_change` (`2026-12-25`) paired a genuine Tier 1 Form 8-K Item 5.02 board officer review with an unrelated arXiv interpretability paper (`[ev:18203]`) and a robotics podcast excerpt (`[ev:3067]`) that happened to mention Meta alongside leadership/researcher keywords.
     - `NVDA` `people_org_change` external refs included multi-company podcast interviews mentioning partner executives (e.g., Nebius / Dassault / Perplexity) alongside NVIDIA.
     - `TSM` `attention_spike` (`hacker_news`) captured occasional broad developer threads where `TSM`/`TSMC` appeared tangentially.
   - **Takeaway & Planned Improvement**: Current company-level multi-source aggregation reliably surfaces *breadth of activity*, but claiming independent confirmation of a *specific single event* requires embedding-based event clustering (using our existing `evidence_chunks.embedding VECTOR(1536)` column) before counting corroboration.
2. **Calendar-Edge Baseline Compression in `attention_spike`**:
   - RSS and YouTube Atom feeds expose only the most recent 10–25 entries. When feeds publish frequently in the last 7 days, the prior 30-day window looks artificially thin (`META 22.22x`, `MSFT 13.33x` on `2026-12-25`), inflating spike ratios until continuous scheduled ingestion builds full 30-day baselines.
3. **Lexicon Polarity Sensitivity in `sentiment_shift` / `management_tone_shift`**:
   - Engineering and SEC compliance prose routinely uses terms such as `"constraints"`, `"cost"`, or `"bottleneck"` without implying business deterioration. Keeping exact contributing chunk references (`selectBestContributingChunks`, restricted strictly to the scored 8,000-character body overlap) ensures the Analyst Agent reads full verbatim text before altering a thesis.

### Observed False Negatives & Data Limitations (漏报与局限)
1. **Private Company Financial & Leadership Opacity (`OPENAI`)**:
   - Without SEC 10-K/10-Q or Form 8-K filings, revenue, margins, cash flow, and formal executive turnover remain unobservable unless explicitly published in official blog/interview transcripts.
2. **Zero-Cost Source Access Constraints (`Twitter/X`, `Reddit`, Live `data.sec.gov`)**:
   - Under zero-cost constraints, `Twitter/X` offers no free official read API, `Reddit` RSS frequently returns HTTP 403/429 without OAuth, and `data.sec.gov` can time out behind regional proxies. Rather than fabricating mock items, our adapters explicitly log missing/failed endpoints and clearly tag third-party fallback financial rows (`yahoo-finance:*`, `derived-yahoo-finance:*`, Tier 3) separately from official SEC XBRL (`us-gaap:*`, `derived:*`, Tier 1).
