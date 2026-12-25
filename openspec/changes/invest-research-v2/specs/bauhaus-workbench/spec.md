## Purpose

Defines the Bauhaus-styled React web workbench built exclusively from registered modern UI components with icon-first visual hierarchy and four dedicated views for Agent Conversation, Data Engine, Context Builder, and Memory System.

## ADDED Requirements

### Requirement: Strict component reuse and Bauhaus icon-first UI/UX
The web workbench SHALL be built with React, TypeScript, Vite, Tailwind CSS, registered shadcn/ui (Radix UI) components, `lucide-react` icons, and `recharts`, adhering to Bauhaus modernism (warm architectural paper surface `#F5F3EE`, crisp `#FFFFFF` cards, obsidian ink `#141413`, functional cobalt `#1D4ED8`, vermilion `#D63B25`, ochre `#EAB308`, sharp modular grid, zero text separators, zero AI kickers, icon-first affordances, and natural left-to-right workflow guidance).

#### Scenario: Workbench loads cleanly with zero console errors and immediate visual workflow guidance
- **WHEN** a user opens the workbench root URL in a desktop browser
- **THEN** the left geometric navigation rail clearly surfaces the four core views with icons, the ticker/date controls guide company selection, and zero browser console errors or broken layout overflows occur

### Requirement: Four dedicated interactive workbench views backed by live REST and SSE APIs
The workbench SHALL provide four synchronized views driven by live PostgreSQL data via `/api/*`:
1. **Agent Conversation**: interactive multi-turn research chat and one-click report generation displaying live streaming tool calls, grounded citation badges, and Verifier self-audit gauges.
2. **Data Engine Visualization**: live pipeline diagram of source adapters → PostgreSQL 16 storage counts → Signal Detector confidence cards + interactive Recharts financial trends and evidence explorer.
3. **Context Builder Visualization**: stacked Bauhaus layer chart and budget utilization meter from `context_snapshots` showing System Instructions, Memory Card, Financial Summary, Ranked Evidence Pool, and retained vs pruned chunks.
4. **Memory System Visualization**: three-column visualization of Working Memory (Pi session branch state), Episodic Memory (historical thesis/hypotheses timeline), and Semantic Memory (temporally versioned aliases, key people, and filter rules).

#### Scenario: Switching ticker and as_of date updates all four views coherently
- **WHEN** a user switches from `NVDA` to `OPENAI` or changes `as_of_date`
- **THEN** Agent Conversation, Data Engine, Context Builder, and Memory System views refresh from `/api/*` reflecting the selected company and temporal cutoff (showing explicit non-public financial data-gap state for `OPENAI`)
