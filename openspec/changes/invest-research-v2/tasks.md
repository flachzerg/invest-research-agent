## 1. Workspace Bootstrap & 14-Table PostgreSQL Schema

- [ ] 1.1 Initialize modular TypeScript ESM workspace (`package.json`, `tsconfig.json`, `vitest.config.ts`, `pnpm-workspace.yaml`, `docker-compose.yml`, `.env.example`, `.gitignore`) with `@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai`, `@earendil-works/pi-schema`, `pg`, `commander`, `dotenv`, `fast-xml-parser`, `tsx`, `vitest`; verify `pnpm install` and `pnpm typecheck` succeed cleanly.
- [ ] 1.2 Author `sql/001_init.sql` (14 tables including `context_snapshots`, `pgvector`, full SEC period identity, `signals.as_of_date`, `tool_traces.structured_output`, `semantic_memory.valid_from/valid_to`) and `sql/002_seed.sql` (6 companies, source catalog covering core + extension sources, baseline semantic memory); verify idempotent migration twice against PG16.
- [ ] 1.3 Author externalized Markdown prompt templates (`prompts/system-analyst.md`, `prompts/report-structure.md`, `prompts/self-repair.md`) using concise affirmative guidance; verify `templates.ts` loads and interpolates cleanly.

## 2. Five Framework-Independent Core Modules (Zero `pi-*` Imports)

- [ ] 2.1 Implement `src/modules/data-engine/` (`storage/pool.ts`, `storage/migrate.ts`, `storage/queries.ts`, `ingestion/types.ts`, `ingestion/http.ts`, `ingestion/chunker.ts`, `ingestion/runner.ts`, MVP adapters `sec-edgar.ts`, `rss.ts`, `hacker-news.ts`, and `signals/` detectors for `attention_spike` and `people_org_change`); verify zero `pi-*` imports and passing unit/PG integration tests.
- [ ] 2.2 Implement `src/modules/memory/` (`working.ts`, `episodic.ts`, `semantic.ts`, `index.ts`) supporting temporal isolation and JSON branch serialization; verify zero `pi-*` imports and point-in-time isolation tests.
- [ ] 2.3 Implement `src/modules/context-builder/` (`templates.ts`, `ranker.ts`, `compiler.ts`) compiling layered `ContextPackage`s within `MAX_CONTEXT_CHARS` and persisting `context_snapshots`; verify zero `pi-*` imports and snapshot persistence tests.
- [ ] 2.4 Implement `src/modules/tools/` (`valuation.ts`, `guardrails.ts`, `definitions.ts`) and `src/modules/verifier/` (`parser.ts`, `verifier.ts`) with chunk-bounded quote matching, DB-grounded valuation, SQL/trace numeric reconciliation, and Tier-4 hierarchy enforcement; verify zero `pi-*` imports and full defect-interception tests.

## 3. Thin Pi Coding Agent Runtime & Headless Interfaces (MVP Baseline)

- [ ] 3.1 Implement `src/runtime/pi/` (`provider.ts`, `windowing.ts` turn-safe tool-pair pruner, official `ExtensionFactory` files `research-tools.ts`, `temporal-guardrail.ts`, `context-memory.ts`, `verifier-lifecycle.ts`, and `session-runner.ts` using `createAgentSession({ noTools: "builtin" })`); verify built-in coding tools are excluded, Working Memory reconstructs from session tree, and tool pairs are never split during windowing.
- [ ] 3.2 Implement `src/interfaces/cli/index.ts` and `src/interfaces/api/server.ts` (REST + SSE chat/report/context/memory/data-engine endpoints) and full test suite (unit, PG integration, point-in-time anti-leakage proof); verify `pnpm typecheck && pnpm test` passes 100%.
- [ ] 3.3 Create public GitHub repository via `gh repo create`, commit clean MVP baseline, push `main`, and verify remote status.

## 4. PR #1 — Bauhaus Modular Workbench UI/UX & Helium Independent Browser QA

- [ ] 4.1 Build `apps/web/` with React, Vite, TypeScript, Tailwind CSS, registered shadcn/ui (Radix) components, `lucide-react`, and `recharts` following `docs/prototypes/` Bauhaus design tokens, icon-first visual hierarchy, zero text separators, zero AI kickers, and four interactive views (Agent Conversation, Data Engine, Context Builder, Memory System); verify `pnpm --filter web build` succeeds cleanly.
- [ ] 4.2 Open PR #1 on GitHub, link PR, run independent Astra PR review, and have Helium perform independent browser QA proposing bold UX/layout improvements; iterate and merge clean PR.

## 5. PR #2 — Full Multi-Source Data Acquisition (Helium) & 4-Type Signal Engine

- [ ] 5.1 Implement remaining core & extension adapters (`youtube.ts`, `twitter-x.ts`, `reddit.ts`, `arxiv.ts`, plus Playwright/opencli-backed public collectors) and remaining 2 signal detectors (`sentiment_shift`, `management_tone_shift`), collecting real data across ≥6 companies (`NVDA`, `MSFT`, `META`, `GOOGL`, `TSM`, `OPENAI`) with ≥1 incremental update record and real financial disclosures; verify idempotency and multi-source DB population.
- [ ] 5.2 Open PR #2 on GitHub, link PR, run independent Astra PR review, address findings, and merge.

## 6. PR #3 — Backtest Experiments, Reproducible Seed Snapshot, Final Reports & Helium Assignment Audit

- [ ] 6.1 Run 4-week historical replay (single-source vs cross-source), incremental update before/after comparison, and point-in-time anti-leakage backtest; export `data/seed.sql`, generate real verified fundamental research report (`reports/`), and author `README.md`, `docs/design.md`, and `docs/backtest.md`.
- [ ] 6.2 Open PR #3 on GitHub, link PR, run independent Astra PR review, merge, and have Helium perform a complete final audit against the assignment PDF, iterating on any discovered gaps until clean.
