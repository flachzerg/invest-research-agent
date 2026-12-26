# Invest Research Agent

> Verifiable US Tech Fundamental Research Agent built on **PostgreSQL 16 (`pgvector` + `tsvector`)**, **five framework-independent domain modules**, a thin headless **`@earendil-works/pi-coding-agent`** Extension runtime (`noTools: "builtin"`), and a **Bauhaus Modular Web Workbench**.

## 1. System Architecture

```mermaid
flowchart LR
  subgraph Domain["Five Independent Domain Modules (Zero pi-* Imports)"]
    DE["Data Engine\n8 Source Adapters · Offset Chunker\nPostgreSQL 16 (14 Tables) · 4 SQL Signals"]
    MEM["Memory System\nWorking · Episodic (as_of_date)\nSemantic (valid_from / valid_to)"]
    CTX["Context Builder\n4-Layer Compiler · Credibility×Decay Ranker\ncontext_snapshots Persistence"]
    TOOLS["Domain Tools (6)\nFinancials · Evidence · People\nSignals · Quote · Valuation"]
    VER["Verification Engine\nVerbatim Quote · SQL/Model Recheck\nTier-4 Downgrade · Self-Audit Appendix"]
  end

  subgraph Runtime["Thin Pi Headless Runtime (noTools: builtin)"]
    PI["AgentSession + 4 Official Extensions\nresearch-tools · temporal-guardrail\ncontext-memory · verifier-lifecycle"]
  end

  subgraph Interfaces["Interfaces"]
    CLI["Headless CLI"]
    API["REST + SSE API"]
    WEB["Bauhaus Workbench\n(React · shadcn/ui · Recharts)"]
  end

  DE --> CTX
  MEM --> CTX
  DE --> TOOLS
  CTX --> PI
  TOOLS --> PI
  MEM --> PI
  PI --> VER
  VER --> MEM
  CLI --> PI
  API --> PI
  WEB --> API
```

**Hard Engineering Guarantees**
- **Strict Decoupling**: `src/modules/**` has **0** `@earendil-works/pi-*` imports (enforced by [tests/architecture.test.ts](tests/architecture.test.ts)).
- **Point-in-Time Isolation**: Every SQL query truncates on `published_at <= :as_of_date` / `disclosed_at <= :as_of_date`, reinforced by `temporal-guardrail` tool blocking, valid-time `semantic_memory`, and `max(published, updated, transcriptAvailableAt)` ingestion timestamps.
- **Zero-Hallucination Loop**: Financials are computed in PostgreSQL SQL, valuations run in deterministic TypeScript, quotes match `[char_start, char_end)` slices verbatim, and Tier-4-only claims are downgraded automatically.

## 2. Prerequisites & Quick Start (Zero-Cost Reproducible)

**Requirements**: Node.js `>= 22.19`, `pnpm >= 9`, Docker Desktop (for PostgreSQL 16 + `pgvector`), and an OpenAI-compatible LLM API key (e.g., DashScope / OpenAI / Gemini / local Ollama).

```bash
# 1. Start PostgreSQL 16 + pgvector (mapped to localhost:55432)
docker compose up -d

# 2. Configure environment & install dependencies
cp .env.example .env
# Edit .env to set DASHSCOPE_API_KEY (or LLM_API_KEY / LLM_BASE_URL / LLM_MODEL)
pnpm install

# 3. Migrate schema (14 tables) & restore reproducible sample DB snapshot
pnpm cli db:migrate
# Restore into an empty database (refuses to overwrite existing business rows unless -- --force is passed):
pnpm db:restore-seed
# To explicitly overwrite an existing local database with the sample snapshot:
# pnpm db:restore-seed -- --force
```

## 3. Core CLI & Web Commands

```bash
# Ingest multi-source data (idempotent incremental sync)
pnpm cli ingest --sources sec_edgar,rss,podcast,youtube,hacker_news,arxiv --mode incremental

# Detect 4-type signals (attention_spike, people_org_change, sentiment_shift, management_tone_shift)
pnpm cli signals --as-of 2026-12-25

# Generate & deterministically verify a single-company fundamental report
pnpm cli report --company NVDA --as-of 2026-12-25 --output reports/NVDA_2026-12-25.md

# Re-run standalone deterministic Verifier on any stored report_id
pnpm cli verify --report-id 1

# Run reproducible backtest (incremental diff, 4-week single vs cross-source replay, T1/T2 anti-leakage)
pnpm backtest

# Start REST/SSE API + Bauhaus Web Workbench (http://127.0.0.1:3080)
pnpm web:build && pnpm api

# Run full verification suite (typecheck, architecture boundary, unit, PG integration, anti-leakage, UI conventions)
pnpm typecheck && pnpm test
```

## 4. How to Add a New Data Source Adapter

1. Implement `SourceAdapter` in `src/modules/data-engine/ingestion/adapters/<name>.ts` returning `NormalizedRawItem[]` (plus optional `NormalizedFinancialMetric[]` and `NormalizedPeopleEvent[]`).
2. Register the adapter inside `getDefaultAdapters()` in [src/modules/data-engine/ingestion/runner.ts](src/modules/data-engine/ingestion/runner.ts).
3. Add the source entry (with `credibility_tier` 1–4 and `role_label`) into the `sources` table via an idempotent SQL migration in `sql/`.
4. Run `pnpm cli ingest --sources <source_type> --mode incremental` for deduplication, entity matching, and offset-exact chunking, then run `pnpm cli signals --as-of <YYYY-MM-DD>` to compute updated signals.

## 5. Deliverables Index

- **Architecture & Harness Design**: [docs/design.md](docs/design.md)
- **Backtest, 4-Week Replay & Limitations**: [docs/backtest.md](docs/backtest.md)
- **Verified Fundamental Reports**: [reports/NVDA_2026-12-25.md](reports/NVDA_2026-12-25.md) (Public), [reports/OPENAI_2026-12-25.md](reports/OPENAI_2026-12-25.md) (Private / Data Gap)
- **Reproducible Sample Database**: [data/seed.sql.gz](data/seed.sql.gz) (`pnpm db:restore-seed`) + [data/snapshots/sec-edgar.json](data/snapshots/sec-edgar.json)
- **Presentation Deck**: [docs/presentation.pptx](docs/presentation.pptx)
- **OpenSpec Specification**: [openspec/changes/invest-research-v2/](openspec/changes/invest-research-v2/)
