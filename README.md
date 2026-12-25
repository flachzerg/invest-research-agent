# Invest Research Agent

> Verifiable US Tech Fundamental Research Agent built on **PostgreSQL 16 (`pgvector` + `tsvector`)**, five **framework-independent domain modules**, and a headless **`@earendil-works/pi-coding-agent`** Extension runtime (`noTools: "builtin"`).

## Architecture at a Glance

```mermaid
flowchart LR
  subgraph Domain["Independent Domain Modules (Zero pi-* Imports)"]
    DE["Data Engine\nAdapters · Chunker · PG16 · SQL Signals"]
    MEM["Memory System\nWorking · Episodic · Semantic (Valid-Time)"]
    CTX["Context Builder\n4-Layer Compiler · Ranker · Snapshots"]
    TOOLS["Domain Tools (6)\nFinancials · Evidence · People · Signals · Quote · Valuation"]
    VER["Verification Engine\nQuote Check · SQL/Model Recheck · Tier Guard · Audit"]
  end

  subgraph Runtime["Pi Headless Runtime (noTools: builtin)"]
    PI["AgentSession + 4 Official Extensions\nresearch-tools · temporal-guardrail · context-memory · verifier-lifecycle"]
  end

  subgraph Interfaces["Interfaces"]
    CLI["CLI (Commander)"]
    API["REST + SSE Server"]
    WEB["Bauhaus Web Workbench"]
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

### Core Engineering Guarantees

1. **Strict Module Decoupling**: Everything under `src/modules/` (`data-engine`, `memory`, `context-builder`, `tools`, `verifier`) has zero `@earendil-works/pi-*` imports, verified automatically by [tests/architecture.test.ts](tests/architecture.test.ts).
2. **Official Pi Extension Integration**: `createAgentSession({ noTools: "builtin" })` suppresses coding tools (`bash`, `read`, `edit`, `write`) and wires only our 4 domain extensions (`research-tools`, `temporal-guardrail`, `context-memory`, `verifier-lifecycle`).
3. **Database-Layer Anti-Leakage**: Every SQL query enforces `published_at <= :as_of_date` or `disclosed_at <= :as_of_date`, reinforced by `tool_call` temporal guardrails and valid-time `semantic_memory` / `episodic_memory`.
4. **Deterministic Verification**: Financial trends are computed in PostgreSQL SQL, valuations run in pure TypeScript, direct quotes are verified verbatim against `[char_start, char_end)` slices, and Tier-4-only claims are downgraded automatically.

## Quick Start

```bash
# 1. Start PostgreSQL 16 + pgvector
docker compose up -d

# 2. Configure environment
cp .env.example .env
# Set DASHSCOPE_API_KEY (or LLM_API_KEY) in .env

# 3. Install dependencies & migrate/seed schema (14 tables)
pnpm install
pnpm cli db:migrate

# 4. Ingest multi-source data & detect signals
pnpm cli ingest --companies NVDA,MSFT,META,GOOGL,TSM,OPENAI --since 2025-01-01
pnpm cli signals --as-of 2026-12-26

# 5. Generate & verify a fundamental research report
pnpm cli report --company NVDA --as-of 2026-12-26

# 6. Start REST/SSE API + Bauhaus Workbench
pnpm api
```

## Verification & Tests

```bash
pnpm typecheck
pnpm build
pnpm test
```

## Directory Layout

- `src/modules/data-engine/` — PostgreSQL 16 pool, migrations, SQL queries, multi-source adapters, chunker, signal detectors
- `src/modules/memory/` — Working, Episodic, and Valid-Time Semantic Memory
- `src/modules/context-builder/` — 4-layer `ContextCompiler`, credibility × recency × diversity ranker, `context_snapshots`
- `src/modules/tools/` — 6 pure domain tool definitions, deterministic valuation engine, temporal guardrail & trace logger
- `src/modules/verifier/` — Citation/quote/numeric/tier verifier & Hallucination Self-Audit appendix builder
- `src/runtime/pi/` — Thin Pi SDK provider, turn-safe windowing, 4 official extensions, and headless session runner
- `src/interfaces/` — CLI (`cli/index.ts`) and REST + SSE server (`api/server.ts`)
- `openspec/changes/invest-research-v2/` — OpenSpec proposal, architecture design, capability specs, and task ledger
- `docs/prototypes/` — Bauhaus UI/UX visual prototypes
