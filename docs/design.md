# System Architecture & Engineering Design

## 1. Architectural Philosophy: Decoupled Domain Modules + Thin Pi Runtime

To keep every core投研 capability independently testable, inspectable, and portable across runtimes, the system strictly separates **five framework-independent domain modules** (`src/modules/*`, zero `@earendil-works/pi-*` imports) from the **thin Pi SDK runtime layer** (`src/runtime/pi/*`).

```mermaid
flowchart TB
  subgraph Sources["Multi-Source Adapters (Fault-Isolated)"]
    S1["SEC EDGAR / Financials"]
    S2["Official Blogs & Substack RSS"]
    S3["Podcast RSS & Transcripts"]
    S4["YouTube / X / HN / Reddit / arXiv"]
  end

  subgraph DataEngine["Module 1: Data Engine (src/modules/data-engine)"]
    ING["Idempotent Ingestion Runner\nSHA-256 content_hash · Event Cluster · Offset-Exact Chunker"]
    PG[("PostgreSQL 16 + pgvector + tsvector\n14 Relational & Audit Tables")]
    SIG["Deterministic SQL Signal Engine\nattention_spike · people_org_change · sentiment_shift · management_tone_shift"]
  end

  subgraph Memory["Module 2: Memory System (src/modules/memory)"]
    WM["Working Memory\nSession Branch State"]
    EM["Episodic Memory\nHistorical Theses & Deltas (as_of_date)"]
    SM["Semantic Memory\nAliases · Entities · Rules (valid_from/valid_to)"]
  end

  subgraph Context["Module 3: Context Builder (src/modules/context-builder)"]
    CC["ContextCompiler\n4-Layer Assembly · Credibility×Recency×Diversity Ranker · Budget Pruning"]
    SNAP["context_snapshots\nPersisted Visualizable Audit"]
  end

  subgraph Tools["Module 4: Domain Tools (src/modules/tools)"]
    T6["6 Read-Only Deterministic Tools\nquery_financials · search_evidence · get_people_changes\nget_signals · verify_quote · run_valuation_model"]
    TG["TemporalGuardrailService\nCutoff Validation · tool_traces Persistence"]
  end

  subgraph Verifier["Module 5: Verification Engine (src/modules/verifier)"]
    V["Deterministic Post-Verifier\nVerbatim Quote Match · SQL/Model Numeric Recheck\nTier-4 Downgrade · Self-Audit Table & Evidence Appendix"]
  end

  subgraph PiRuntime["Thin Headless Pi Runtime (src/runtime/pi)"]
    EXT1["Extension: research-tools"]
    EXT2["Extension: temporal-guardrail"]
    EXT3["Extension: context-memory"]
    EXT4["Extension: verifier-lifecycle"]
    SESS["createAgentSession({ noTools: 'builtin' })"]
  end

  Sources --> ING --> PG
  PG --> SIG --> PG
  PG --> Memory
  PG --> CC
  Memory --> CC
  CC --> SNAP --> PG
  PG --> T6
  T6 --> TG --> PG

  T6 --> EXT1 --> SESS
  TG --> EXT2 --> SESS
  CC --> EXT3 --> SESS
  WM --> EXT3
  V --> EXT4 --> SESS
  SESS --> V --> PG
  V --> EM
```

## 2. Database Schema (PostgreSQL 16, 14 Tables)

```mermaid
erDiagram
  companies ||--o{ evidence_chunks : tags
  companies ||--o{ financial_metrics : reports
  companies ||--o{ people_timeline : tracks
  companies ||--o{ signals : triggers
  companies ||--o{ reports : analyzes
  companies ||--o{ episodic_memory : remembers
  companies ||--o{ semantic_memory : configures
  companies ||--o{ context_snapshots : compiles
  sources ||--o{ raw_items : ingests
  raw_items ||--o{ evidence_chunks : splits
  raw_items ||--o{ people_timeline : evidences
  reports ||--o{ verification_logs : audits
  reports ||--o{ tool_traces : traces
  reports ||--o{ context_snapshots : links
  reports ||--o{ episodic_memory : distills
```

### Key Point-in-Time Columns (Zero Future Leakage)
| Table | Temporal Cutoff Column | SQL Constraint |
| :--- | :--- | :--- |
| `raw_items` / `evidence_chunks` | `raw_items.published_at` | `WHERE r.published_at <= :as_of_date` |
| `financial_metrics` | `disclosed_at` (SEC `accepted_at` / `filed_date`) | `WHERE disclosed_at <= :as_of_date` |
| `people_timeline` | `disclosed_at` | `WHERE disclosed_at <= :as_of_date` |
| `signals` | `as_of_date`, `event_window_end` | `WHERE as_of_date <= :as_of_date AND event_window_end <= :as_of_date` |
| `episodic_memory` | `as_of_date` | `WHERE as_of_date <= :as_of_date` |
| `semantic_memory` | `valid_from`, `valid_to` | `WHERE valid_from <= :as_of_date AND (valid_to IS NULL OR valid_to > :as_of_date)` |
| `context_snapshots` | `as_of_date` | `WHERE as_of_date <= :as_of_date` |

## 3. Pi Extension Lifecycle Wiring

1. **`research-tools`**: Registers the 6 domain tools via `pi.registerTool()`. Because `createAgentSession({ noTools: "builtin" })` suppresses `bash`/`read`/`edit`/`write`, the model can never shell out or bypass database guardrails.
2. **`temporal-guardrail`**:
   - `tool_call`: Validates `as_of_date` / `until` against session cutoff; blocks future dates with `{ block: true, reason }` and persists a `tool_traces` row.
   - `tool_result`: Truncates oversized tool text structurally, updates `WorkingMemory`, and appends a branch-safe `research_working_state` entry via `pi.appendEntry()`.
   - `tool_execution_end`: Finalizes immutable `tool_traces` records for every completed, errored, or blocked call.
3. **`context-memory`**:
   - `session_start` & `session_tree`: Reconstructs `WorkingMemory` from `ctx.sessionManager.getBranch()`.
   - `before_agent_start`: Runs `ContextCompiler.compile()`, persists a `context_snapshots` row for workbench visualization, and injects the 4-layer system prompt.
   - `context`: Runs `pruneMessagesPreservingToolPairs()` so `assistant(toolCall)` + `toolResult` pairs are never split during window pruning.
4. **`verifier-lifecycle`**:
   - `turn_end`: Guides synthesis cleanly once tool-call budget is reached.
   - `agent_before_settle`: In report mode, checks citation coverage and triggers at most 1 bounded self-repair pass before final deterministic verification.

## 4. Context Builder, Signal Thresholds & Anti-Hallucination Hierarchy

### 4.1 Context Builder Ranking, Truncation & Token Control
- **4-Layer Assembly (`ContextCompiler`)**:
  1. **System Policy Layer** (`prompts/system-analyst.md` + `prompts/report-structure.md`): Affirmative analyst instructions, citation grammar, and abstention rules.
  2. **Isolated Memory Layer** (`MemoryService`): Valid-time `semantic_memory` (aliases, key people, filter rules) + pre-cutoff `episodic_memory` (prior theses & tracked signals).
  3. **Structured Financial & Signal Summary**: SQL-derived QoQ/YoY trends + active pre-cutoff signals.
  4. **Ranked Evidence Pack** (`rankAndDiversifyEvidence` in `src/modules/context-builder/ranker.ts`): Scores candidate chunks by `credibilityWeight(tier) × exp(-0.015 × ageDays) × (1 + relevanceRank)` (recency half-life ~46.2 days), applies a soft per-`sourceType` diversity cap (`Math.max(1, Math.floor(limit × 0.5))`, backfilling remaining slots if total < `limit`), and enforces strict budget pruning within `MAX_CONTEXT_CHARS` (default `80,000` chars in `src/config.ts`, configurable via env).
- **Observability**: Every compilation persists a `context_snapshots` record capturing layer char budgets, retained chunks, and pruned count for inspection in the Bauhaus Web Workbench.
- **Turn-Safe Windowing (`src/runtime/pi/windowing.ts`)**: `pruneMessagesPreservingToolPairs()` groups `assistant(toolCall)` and matching `toolResult` messages into atomic units so long multi-tool sessions never split tool pairs when pruning history.

### 4.2 Source Matrix & 4-Type Signal Thresholds
| Signal Type | Window & Method | Default Threshold | Official / Corroboration Guard |
| :--- | :--- | :--- | :--- |
| `attention_spike` | SQL `COUNT(DISTINCT COALESCE(event_cluster_id, content_hash))`: 7d vs prior 30d weekly baseline | `count7d >= 3` and `ratio >= 2.0x` (or `>= 5` when baseline is 0) | Cross-source types boost confidence (`+0.10/type`, max `0.95`); Tier-4-only capped `<= 0.45` |
| `people_org_change` | Tier 1 `people_timeline` (SEC 8-K Item 5.02, 180d) + external `talent_flow` corroboration (30d) | `>= 1` official disclosure or external talent lead | Linked `raw_items.published_at <= as_of_date` verified; legacy/named 8-K deduplicated per filing |
| `sentiment_shift` | Negation-aware lexicon polarity across deduplicated article text (≤8,000 chars): 14d vs prior 30d | `recent >= 3`, `baseline >= 2`, `|delta| >= 0.22` | Directional chunk selection strictly within scored body overlap |
| `management_tone_shift` | Confident vs cautious lexicon score on company-owned primary channels: 30d vs prior 90d | `recent >= 2`, `baseline >= 2`, `|delta| >= 0.20` | Strictly limited to target company's `sec_edgar`, `official_blog`, explicit `official: true` YouTube, or explicit `isOfficialExecutive` Twitter/X |

### 4.3 Credibility Hierarchy & Verifier Enforcement
- **Tier 1**: Official disclosures (SEC filings, IR releases) — `financial_metrics` UPSERT protects official `us-gaap:*` / `ifrs-full:*` rows from third-party `yahoo-finance:*` fallback overwrites.
- **Tier 2**: Direct executive / founder / researcher primary statements (official blogs, verified official channels, podcasts, arXiv with `published_at = max(published, updated)`).
- **Tier 3**: Independent reputable tech/financial research publications (SemiAnalysis, Stratechery, verified public X accounts).
- **Tier 4**: Community discussions & unconfirmed leads (Hacker News, Reddit).

**Hard Verification Enforcement**:
- Every factual statement requires `[ev:<chunk_id>]`, `[fin:<metric_id>]`, or `[val:<case>]`.
- Any direct quote is checked verbatim against `evidence_chunks.quote_text` (guaranteed to satisfy `raw_items.body_text.slice(char_start, char_end) === quote_text`).
- Financial figures and valuation scenarios are verified within 0.5% tolerance against SQL `financial_metrics` and `tool_traces` (`run_valuation_model`).
- Claims labeled `[事实-官方披露]` supported solely by Tier-4 chunks are automatically downgraded to `[未证实线索-仅社区来源]`.
- Tier-4-only signals are hard-clamped to `confidence <= 0.45` regardless of semantic policy overrides.

## 5. Adding a New Data Source Adapter

1. Implement `SourceAdapter` in `src/modules/data-engine/ingestion/adapters/<source>.ts` returning `NormalizedRawItem[]`, optional `NormalizedFinancialMetric[]`, and `NormalizedPeopleEvent[]`.
2. Register the adapter in `getDefaultAdapters()` (`src/modules/data-engine/ingestion/runner.ts`).
3. Insert the source metadata and credibility tier (1–4) into the `sources` table (`sql/002_seed.sql` or SQL insert).
4. Run `pnpm cli ingest --sources <source_type>`.
