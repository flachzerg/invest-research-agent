## Why

Fundamental investment research on US technology companies demands an inspectable, general-purpose system where factual storage, memory evolution, context assembly, deterministic tools, and verification each have clear, independent boundaries. Embedding domain logic directly inside an LLM runner obscures how database facts flow into prompts and couples long-term memory to a single agent loop.

This change (`invest-research-v2`) rebuilds the system around five framework-independent domain modules (`data-engine`, `memory-system`, `context-builder`, `domain-tools`, `verification-engine`) wired into a thin, headless `@earendil-works/pi-coding-agent` runtime via official Pi Extensions (`noTools: "builtin"`), paired with a Bauhaus modular web workbench visualizing Agent Conversation, Data Engine, Context Builder, and Memory System.

## What Changes

- Establish a clean monorepo/modular TypeScript ESM architecture separating five zero-Pi domain modules (`src/modules/data-engine`, `src/modules/memory`, `src/modules/context-builder`, `src/modules/tools`, `src/modules/verifier`) from a thin Pi Runtime integration layer (`src/runtime/pi`) and thin delivery interfaces (`src/interfaces/cli`, `src/interfaces/api`).
- Provision PostgreSQL 16 (`pgvector`) with 14 normalized tables (adding `context_snapshots` alongside the 13 core fact/audit/memory tables so every compiled context package is inspectable in the UI and auditable post-run).
- Implement pluggable multi-source ingestion supporting core sources (Podcast RSS/transcript, YouTube RSS/transcripts, Twitter/X public/Playwright/opencli snapshots) and extension sources (SEC EDGAR, Official Blogs/Substack RSS, Hacker News Algolia, Reddit RSS, arXiv author affiliations) across at least 6 companies (`NVDA`, `MSFT`, `META`, `GOOGL`, `TSM`, `OPENAI`).
- Implement SQL-driven financial trend analysis (`YoY`/`QoQ` with strict `QTD`/`YTD`/`FY` separation and restatement tie-breaking) and all four signal detectors (`attention_spike`, `people_org_change`, `sentiment_shift`, `management_tone_shift`) with cross-source corroboration scoring.
- Implement the Pi Runtime using `@earendil-works/pi-coding-agent` headless `createAgentSession({ noTools: "builtin" })`, official `ExtensionAPI` extensions (`research-tools`, `temporal-guardrail`, `context-memory`, `verifier-lifecycle`), externalized Markdown prompt templates (`prompts/`), session-tree Working Memory (`details` + `pi.appendEntry` + `getBranch()`), and turn-safe message windowing.
- Build a Bauhaus-styled React + Vite + Tailwind + shadcn/ui (Radix) + Lucide + Recharts web workbench strictly reusing registered modern UI components, using icon-first visual communication and four dedicated views (Agent Conversation, Data Engine Visualization, Context Builder Visualization, Memory System).
- Deliver the MVP baseline to a new public GitHub repository via `gh`, then evolve through decoupled PRs independently reviewed by Astra and browser-verified by Helium.

## Capabilities

### New Capabilities
- `data-engine`: Normalized PostgreSQL 16 (+ pgvector) storage, pluggable multi-source ingestion adapters (core + extension sources), idempotent deduplication/chunking, SQL financial trends, and 4-type signal detection.
- `memory-system`: Independent three-tier memory service covering session-tree Working Memory, immutable cross-run Episodic Memory, and temporally versioned Semantic Memory shared by ingestion, signals, context compilation, runtime, and UI.
- `context-builder`: Independent layered Context Compiler combining externalized prompt templates, memory cards, financial summaries, and credibility/recency/diversity-ranked evidence under deterministic budgets with persisted `context_snapshots`.
- `domain-tools`: Six framework-independent deterministic research tools (including DB-grounded valuation) wrapped by temporal `as_of_date` guardrails and structured `tool_traces` persistence.
- `verification-engine`: Zero-LLM deterministic report auditor checking citation coverage, three-tier attribution tags, chunk-bounded verbatim quotes, SQL/valuation numeric reconciliation, and Tier-4 hierarchy, appending audit stats and evidence appendices.
- `pi-runtime`: Thin `@earendil-works/pi-coding-agent` headless SDK runtime (`noTools: "builtin"`) with official `ExtensionAPI` plugins, turn-safe tool-pair context pruning, DashScope OpenAI-compatible provider registration, and streaming SSE/CLI events.
- `bauhaus-workbench`: Bauhaus-styled React + shadcn/ui + Lucide + Recharts web console with icon-first visual hierarchy and four interactive views (Agent Conversation, Data Engine, Context Builder, Memory System) consuming the REST/SSE API.

### Modified Capabilities
<!-- None: clean architectural baseline on Option 2. -->

## Impact

- **Codebase organization**: Clean separation between domain modules (`src/modules/*`), Pi runtime bindings (`src/runtime/pi/*`), externalized templates (`prompts/*`), headless interfaces (`src/interfaces/*`), and modern component-driven frontend (`apps/web/*`).
- **Dependencies**: Backend adds `@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai`, `@earendil-works/pi-schema`, `pg`, `commander`, `dotenv`, `fast-xml-parser`; frontend (`apps/web`) uses React 19, Vite, Tailwind CSS, shadcn/ui (Radix UI primitives), `lucide-react`, `recharts`.
- **Delivery workflow**: MVP baseline pushed to public GitHub repo via `gh`; subsequent capabilities delivered as decoupled PRs with Astra independent review and Helium browser & assignment QA.
