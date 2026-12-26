# Backtest, Incremental Verification & Limitations Report (`docs/backtest.md`)

> Executed reproducibly via `pnpm backtest` ([scripts/run-backtest.ts](../scripts/run-backtest.ts)) against live PostgreSQL 16 data covering **6 companies** (`NVDA`, `MSFT`, `META`, `GOOGL`, `TSM`, `OPENAI`) and **8 source types** (`sec_edgar`, `rss`, `podcast`, `youtube`, `hacker_news`, `arxiv`, plus `reddit` / `twitter_x` snapshot adapters). Raw structured output is archived in [data/backtest-results.json](../data/backtest-results.json).

---

## 1. Incremental Update Before / After Comparison

Two consecutive ingestion runs were executed against a freshly migrated PostgreSQL 16 schema (`001_init.sql` → `002_seed.sql` → `003_seed_sources_v2.sql`):

| Metric | Run #1 (`full`, baseline) | Run #2 (`incremental`, delta) | Observation |
| :--- | ---: | ---: | :--- |
| Status | `partial_success` | `partial_success` | Transient upstream 503/429/timeouts isolated cleanly without aborting healthy sources |
| `items_fetched` | 304 | 392 | Recovered previously timed-out feeds (Dwarkesh Podcast, MSFT Blog, HN TSM/OPENAI, arXiv) |
| `items_inserted` | 302 | 114 | Only genuinely unseen items inserted |
| `items_deduped` | 2 | **278** | 100% deduplication via `content_hash` + legacy SEC `(source_id, external_id)` key |
| `chunks_created` | 1,800 | 15,791 | Offset-exact paragraphs (`body_text.slice(char_start, char_end) === quote_text`) |
| `financial_metrics` upserted | 305 | 305 (0 duplicates) | Natural-key UPSERT with official SEC XBRL priority protection |
| `people_timeline` inserted | 20 | **0** | 100% idempotent SEC Form 8-K Item 5.02 leadership events |

### Corpus Distribution After Incremental Sync

| Source Type | Credibility Tier | `raw_items` | `evidence_chunks` | Notes |
| :--- | :---: | ---: | ---: | :--- |
| `sec_edgar` | Tier 1 | 100 | 100 | 100 filings, 305 financial metrics, 20 Form 8-K Item 5.02 events |
| `rss` (Official Blogs) | Tier 2 | 78 | 1,799 | NVIDIA, OpenAI, Microsoft, Google DeepMind official feeds |
| `podcast` | Tier 2 | 20 | 14,922 | Dwarkesh Podcast full-length transcripts |
| `youtube` | Tier 2 | 60 | 260 | Official company channels (`official: true`) + tech interview channels |
| `arxiv` | Tier 2 | 32 | 153 | AI/semiconductor research preprints (`published_at = max(published, updated)`) |
| `hacker_news` | Tier 4 | 126 | 357 | Developer & community discussions (confidence strictly capped `<= 0.45` alone) |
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

## 2. Four-Week Historical Replay (Single-Source vs Cross-Source)

We replayed four weekly historical cutoffs (`2026-12-04`, `2026-12-11`, `2026-12-18`, `2026-12-25`) across all 6 companies, executing all four deterministic SQL signal detectors strictly under `published_at <= as_of_date` and `disclosed_at <= as_of_date`.

| Replay Cutoff (`as_of_date`) | Total Signals | Single-Source (`indep = 1`) | Cross-Source (`indep >= 2`) | Multi-Source-Type (`types >= 2`) | Avg Confidence (Single) | Avg Confidence (Cross) | Signal Breakdown (`spike` / `people` / `sent` / `tone`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `2026-12-04` | 11 | 8 | 3 | 3 | 0.675 | **0.950** | 1 / 6 / 1 / 3 |
| `2026-12-11` | 11 | 6 | 5 | 4 | 0.683 | **0.850** | 1 / 6 / 1 / 3 |
| `2026-12-18` | 11 | 3 | 8 | 5 | 0.783 | 0.763 | 3 / 4 / 2 / 2 |
| `2026-12-25` | 11 | 2 | **9** | **9** | 0.650 | **0.828** | 4 / 5 / 1 / 1 |
| **4-Week Total** | **44** | **19 (43.2%)** | **25 (56.8%)** | **21 (47.7%)** | **0.698** | **0.828** | **9 / 21 / 5 / 9** |

### Single-Source vs Cross-Source Analysis

1. **Corroboration Separates Durable Catalysts from Local Artifacts**:
   - **High-conviction cross-source examples**:
     - `NVDA` `people_org_change` (`2026-12-18` & `2026-12-25`, confidence `0.95`): 3 official SEC Form 8-K Item 5.02 disclosures corroborated across 4 independent source types (`sec_edgar`, `youtube`, `rss`, `podcast`).
     - `TSM` `attention_spike` (`2026-12-11` `6.13x` & `2026-12-18` `4.00x`, confidence `0.95`): SEC Form 6-K monthly revenue filings corroborated by `arxiv` packaging papers and `hacker_news` developer discussions.
     - `META` `people_org_change` (`2026-12-25`, confidence `0.95`): Official Form 8-K Item 5.02 board officer review corroborated by `arxiv` and `podcast` signals.
   - **Single-source caution examples**:
     - `TSM` `sentiment_shift` on `2026-12-04` (`-0.435`, single-source `arxiv` only, confidence `0.65`) reversed to `+0.232` cross-source (`arxiv` + `hacker_news`) by `2026-12-25` once broader samples arrived — illustrating why single-source lexicon shifts require multi-source confirmation before entering an investment thesis.
     - `MSFT` & `OPENAI` single-source podcast `people_org_change` mentions remain at `0.65` with explicit `counterEvidence` notes until verified by official disclosures.
2. **All Four Signal Categories Active Without Threshold Overfitting**:
   - Every replay week triggered all 4 signal types naturally under general default thresholds (`spikeRatioThreshold = 2.0`, `sentimentDeltaThreshold = 0.22`, `toneDeltaThreshold = 0.20`), with zero Tier-4-only signals escaping the `<= 0.45` confidence cap.

---

## 3. Point-in-Time Anti-Leakage Backtest (`T1` vs `T2`)

To verify zero look-ahead bias on real database records (beyond synthetic unit tests), we ran a real historical cutoff backtest on **`NVDA`** comparing **`T1 = 2026-11-30T23:59:59.999Z`** against **`T2 = 2026-12-25T23:59:59.999Z`**:

| Check Dimension | `T1 = 2026-11-30` Result | `T2 = 2026-12-25` Result | Leakage Count |
| :--- | :--- | :--- | :---: |
| Latest QTD Revenue (`queryFinancialTrends`) | **`FY2027-Q2`** (`period_end = 2026-07-26`, `filed_date = 2026-08-26`, `$96.221B`) | **`FY2027-Q3`** (`period_end = 2026-10-25`, `filed_date = 2026-12-09`, `$115.844B`) | **0** |
| Evidence Search (`searchEvidence`) | 0 items with `published_at > T1` | Full December corpus visible | **0** |
| Leadership Changes (`getPeopleChanges`) | 0 rows with `disclosed_at > T1` or linked `raw_items.published_at > T1` | Includes Dec 2026 disclosures | **0** |
| Active Signals (`getSignals`) | 0 signals with `as_of_date > T1` or `event_window_end > T1` | All 4 weekly snapshots visible | **0** |
| Context Compiler (`ContextCompiler.compile`) | 12 retained chunks, **0** post-T1 chunks | Full current context window | **0** |
| Verifier Post-Check (`verifyAndFinalizeReport`) | Probe citing real Dec chunk (`[ev:1]`) **blocked** (`invalid_citation`, `citationCoverage = 0`) | Allowed at T2 | **Blocked** |

> **Key Look-Ahead Proof**: `NVDA FY2027-Q3` ended on **`2026-10-25`** (36 days *before* `T1 = 2026-11-30`), yet its SEC Form 10-Q was not filed until **`2026-12-09`** (9 days *after* `T1`). Because our SQL filters strictly by `disclosed_at <= :as_of_date` rather than `period_end`, `T1` queries never leak unfiled quarterly earnings!

---

## 4. False Positives, False Negatives & Honest Limitations Post-Mortem

### Observed False Positives (误报)
1. **Calendar-Edge Baseline Compression in `attention_spike`**:
   - RSS and YouTube Atom feeds typically expose only the latest 10–25 entries. When a feed updates frequently in the last 7 days, the prior 30-day window can look artificially sparse (`META 22.22x`, `MSFT 13.33x` on `2026-12-25`), inflating spike ratios relative to a continuously archived 90-day corpus.
   - **Mitigation**: Require multi-day continuous scheduled ingestion (`cron` / GitHub Actions) to build deep 30-day baselines, and prioritize spikes corroborated across `>= 2` independent source types.
2. **Lexicon Polarity Sensitivity in `sentiment_shift` / `management_tone_shift`**:
   - Technical papers or SEC risk disclosures naturally contain terms like `"constraints"`, `"cost"`, or `"bottleneck"`, which can produce mild negative deltas (`-0.21` to `-0.33`) even when describing standard engineering tradeoffs rather than worsening business fundamentals.
   - **Mitigation**: Our Verifier and Context Builder preserve the exact contributing paragraph chunk (`selectBestContributingChunks` restricted strictly to the scored 8,000-character overlap) so the Analyst Agent reads full verbatim context before elevating any signal into a thesis change.

### Observed False Negatives (漏报)
1. **Private Company Leadership & Funding Gaps (`OPENAI`)**:
   - Because `OPENAI` has no SEC Form 8-K Item 5.02 or 10-K/10-Q filings, executive turnover and revenue figures rely on public blogs, interviews, and transcripts; subtle researcher departures not explicitly reported in RSS/podcasts can be missed.
2. **Rate-Limited / Login-Gated Sources (`Twitter/X`, `Reddit`, Live `data.sec.gov`)**:
   - Under zero-cost constraints, `Twitter/X` has no free official read API, `Reddit` RSS frequently returns HTTP 403/429 without OAuth, and `data.sec.gov` can time out behind certain regional proxies. Rather than fabricating mock items, our adapters explicitly log failed/missing inputs and fall back only to verified, provenance-tagged snapshots (`data/snapshots/sec-edgar.json`, clearly distinguishing `us-gaap:*` official XBRL from `yahoo-finance:*` / `derived-yahoo-finance:*` fallback metrics).
3. **Sub-Paragraph Entity Disambiguation**:
   - Alias matching (`matchCompaniesForItem`) associates long multi-company podcast transcripts (e.g., Dwarkesh Podcast episodes discussing NVDA, MSFT, META, and OpenAI simultaneously) with all mentioned companies, which can dilute company-specific chunk relevance if keyword frequency isn't filtered further by topic tags.
