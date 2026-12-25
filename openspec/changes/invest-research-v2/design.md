## Context

See `proposal.md` for motivation and capability scope. This design establishes Option 2: five zero-Pi domain modules communicating over a normalized PostgreSQL 16 (`pgvector`) fact bus, bridged into `@earendil-works/pi-coding-agent` headless `createAgentSession({ noTools: "builtin" })` through official `ExtensionAPI` extensions, and visualized by a Bauhaus React + shadcn/ui workbench modeled on `docs/prototypes/bauhaus-workbench-agent-context.jpg` and `docs/prototypes/bauhaus-data-memory.jpg`.

## Goals / Non-Goals

**Goals:**
- Keep `src/modules/data-engine`, `src/modules/memory`, `src/modules/context-builder`, `src/modules/tools`, and `src/modules/verifier` completely free of `@earendil-works/pi-*` imports so every core domain component is independently testable, readable at a glance, and reusable outside Pi.
- Isolate all `@earendil-works/pi-coding-agent` / `@earendil-works/pi-ai` usage strictly inside `src/runtime/pi/` (official `ExtensionAPI` extensions, `ModelRuntime` provider registration, `SessionManager` tree-backed working memory, and turn-safe message windowing).
- Externalize all research prompts and report section definitions into `prompts/` Markdown templates using concise, affirmative instructions.
- Deliver the MVP baseline to a public GitHub repository (`gh repo create`), then ship subsequent expansions (multi-source ingestion via Playwright/opencli/YouTube/X/Reddit/arXiv, remaining 2 signal detectors, Bauhaus UI/UX + Helium browser QA, 4-week backtest & docs) as decoupled PRs reviewed independently by Astra.
- Respect host resource constraints (~1.9 GB free RAM, lean disk footprint) by keeping build concurrency bounded and reusing lightweight modern component libraries.

**Non-Goals:**
- Hand-written native UI controls in the frontend (all controls reuse registered shadcn/ui Radix primitives + Lucide icons + Recharts).
- Overfitting prompts, verifier rules, or signal thresholds to specific test tickers or synthetic fixtures.

## Decisions

### 1. Strict Hexagonal Module Boundaries (Zero-Pi Domain Core + Thin Pi Runtime)
- **Directory Layout**:
  - `sql/001_init.sql`, `sql/002_seed.sql`: 14-table PostgreSQL 16 (`pgvector`) schema (13 core tables + `context_snapshots`) and 6-company + source catalog seeds.
  - `prompts/`: Externalized Markdown templates (`system-analyst.md`, `report-structure.md`, `self-repair.md`) loaded by `context-builder`.
  - `src/config.ts`: Environment loading (`DATABASE_URL`, `LLM_BASE_URL`, `LLM_MODEL`, `DASHSCOPE_API_KEY`, `SEC_USER_AGENT`, `WEB_PORT`), UTC timestamp parsing, and secret redaction.
  - `src/modules/data-engine/`:
    - `storage/pool.ts`, `storage/migrate.ts`, `storage/queries.ts` (all SQL analytics & `as_of_date` truncation)
    - `ingestion/types.ts`, `ingestion/http.ts`, `ingestion/chunker.ts`, `ingestion/runner.ts`, `ingestion/adapters/` (`sec-edgar.ts`, `rss.ts`, `hacker-news.ts`, plus PR-added `youtube.ts`, `twitter-x.ts`, `reddit.ts`, `arxiv.ts`)
    - `signals/detector.ts` + pluggable detectors (`attention-spike.ts`, `people-org-change.ts`, plus PR-added `sentiment-shift.ts`, `management-tone-shift.ts`)
  - `src/modules/memory/`:
    - `working.ts` (serializable WorkingMemory state & branch merge helpers)
    - `episodic.ts` (`as_of_date < cutoff` loader + structured thesis/hypothesis persistence)
    - `semantic.ts` (`valid_from <= cutoff < valid_to` loader + versioned rule/alias persistence)
    - `index.ts` (`MemoryService` facade shared by ingestion, signals, context-builder, Pi extensions, and API)
  - `src/modules/context-builder/`:
    - `templates.ts` (loads `prompts/*.md` with variable interpolation)
    - `ranker.ts` (credibility tier weight × exponential time decay × 50% per-source-type diversity cap)
    - `compiler.ts` (`ContextCompiler` producing observable `ContextPackage` with exact per-layer char counts + persisting `context_snapshots`)
  - `src/modules/tools/`:
    - `valuation.ts` (DB-grounded bull/base/bear deterministic calculator)
    - `guardrails.ts` (two-layer `as_of_date` gate + normalized `effective_args` + `tool_traces` persistence with `structured_output`)
    - `definitions.ts` (6 framework-independent domain tool handlers + JSON Schema contracts)
  - `src/modules/verifier/`:
    - `parser.ts` (citation/quote/numeric/tag parser + appendix stripper)
    - `verifier.ts` (chunk-bounded Unicode-whitespace verbatim quote check, SQL/valuation numeric reconciliation, Tier-4 downgrade, audit table & evidence appendix rendering, `verification_logs` persistence)
  - `src/runtime/pi/`: **The ONLY directory importing `@earendil-works/pi-*`**
    - `provider.ts`: `ModelRuntime` + DashScope OpenAI-compatible provider setup (`deepseek-v4-pro`, explicit `OpenAICompletionsCompat`, pre-flight API key check)
    - `windowing.ts`: Turn-safe message pruner for `pi.on("context")` that groups `assistant(toolCall)` + matching `toolResult` messages atomically (honoring Pi `compaction.md` cut-point invariant)
    - `extensions/research-tools.ts`: Standard `ExtensionFactory` registering the 6 domain tools via `pi.registerTool()`
    - `extensions/temporal-guardrail.ts`: Standard `ExtensionFactory` subscribing to `tool_call`, `tool_result`, `tool_execution_end`
    - `extensions/context-memory.ts`: Standard `ExtensionFactory` subscribing to `session_start`, `session_tree`, `before_agent_start`, `context`, `session_before_compact`, reconstructing Working Memory from `ctx.sessionManager.getBranch()` and persisting via `pi.appendEntry("research_working_state", ...)`
    - `extensions/verifier-lifecycle.ts`: Standard `ExtensionFactory` subscribing to `agent_before_settle` (max 1 bounded continuation if missing structure) and exposing post-run verification + episodic persistence
    - `session-runner.ts`: Headless `createAgentSession({ noTools: "builtin", resourceLoader, modelRuntime, sessionManager, settingsManager })` wrapper supporting both full report runs and interactive multi-turn chat streaming!
  - `src/interfaces/`:
    - `cli/index.ts`: Headless CLI (`db:migrate`, `ingest`, `signals`, `report`, `verify`, `backtest`)
    - `api/server.ts`: Lightweight Node HTTP REST + SSE API (`/api/health`, `/api/overview`, `/api/companies`, `/api/company/:ticker`, `/api/context/:ticker`, `/api/memory/:ticker`, `/api/chat` SSE, `/api/actions/*`) serving built `apps/web/dist`
  - `apps/web/`: Bauhaus React + Vite + TypeScript + Tailwind CSS + shadcn/ui (Radix) + `lucide-react` + `recharts` SPA consuming `/api/*`.

### 2. Pi Extension Contract Compliance
- Uses `DefaultResourceLoader` with `noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true` and passes our 4 official `ExtensionFactory` modules via `extensionFactories` (plus keeps them standalone-loadable via `pi -e`).
- Passes `noTools: "builtin"` to `createAgentSession()` so `read`, `bash`, `edit`, `write` are never registered or executable during research or backtest runs.
- Registers DashScope custom model directly on `ModelRuntime` via `modelRuntime.registerProvider("dashscope", ...)` (or `pi.registerProvider`) with explicit `compat` (`supportsStore: false`, `supportsDeveloperRole: false`, `maxTokensField: "max_tokens"`, `requiresNonNullAssistantContent: true`).
- Uses `SessionManager.inMemory(cwd)` for ephemeral backtests and persistent JSONL sessions under `.sessions/` for interactive workbench chat so `/tree` / branch inspection works in the Memory System UI.

### 3. Bauhaus Frontend Component System (`apps/web`)
- Registered UI library: **shadcn/ui** built on `@radix-ui/react-tabs`, `@radix-ui/react-tooltip`, `@radix-ui/react-scroll-area`, `@radix-ui/react-dialog`, `@radix-ui/react-progress`, `@radix-ui/react-slot` + `class-variance-authority` + `clsx` + `tailwind-merge` + `lucide-react` + `recharts`.
- Zero hand-written native inputs/buttons/tabs/progress bars: every interactive element composes registered shadcn/ui components styled with Bauhaus design tokens (`--surface-paper: #F5F3EE`, `--ink: #141413`, `--cobalt: #1D4ED8`, `--vermilion: #D63B25`, `--ochre: #EAB308`, `1.5px` crisp borders, `2px` architectural radii).
- Zero text separators (`|`, `·`, `—`, `/`) and zero AI kicker eyebrows; icons lead status and navigation, spatial alignment guides users directly from Ticker/Date selection → Active View → Action/Inspector.

### 4. GitHub PR & Multi-Model Workflow
- Division of labor across models:
  - **Neon (`gemini-4-neon`)**: Architecture lead, OpenSpec, `data-engine` + `memory` + `context-builder` + `tools` + `verifier` + `pi-runtime` core, GitHub repo/PR orchestration, and resolving review findings.
  - **Helium (`gemini-helium`)**: Parallel implementation of Bauhaus React frontend (`apps/web`) & additional source adapters (Playwright / opencli / YouTube / X / Reddit / arXiv), independent browser verification of the live web workbench, and final end-to-end audit against the assignment PDF.
  - **Astra (`codex` / `auto/gpt-6.3-astra`)**: Independent code & spec review on every PR before merge!

## Risks / Trade-offs

- **[Risk] Host memory is tight (~1.9 GB free RAM)** → **Mitigation**: Run at most 1–2 concurrent workers, build frontend cleanly without lingering Vite dev servers during backend tests, and shut down temporary servers right after Helium browser QA.
- **[Risk] `data.sec.gov` may be blocked or throttled on specific proxy exit IPs** → **Mitigation**: Keep SEC EDGAR adapter fault-isolated (`partial_success`), configure proxy/User-Agent properly, and allow Helium to explore alternate zero-cost public financial/source retrieval (Playwright / opencli / SEC mirrors / official investor relations) while strictly recording provenance and `disclosed_at`.
- **[Risk] `pi-coding-agent` dependency footprint vs `pi-agent-core`** → **Mitigation**: Keep `pnpm` hard-linked store on `D:`, avoid unnecessary optional peer packages, and keep all Pi imports isolated inside `src/runtime/pi/`.
