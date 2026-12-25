## Purpose

Defines the framework-independent layered Context Builder that compiles externalized prompt templates, memory cards, financial summaries, and ranked evidence into a budget-constrained, inspectable ContextPackage persisted as `context_snapshots`.

## ADDED Requirements

### Requirement: Externalized layered context compilation with deterministic ranking
The Context Builder SHALL load research instructions and report structure from externalized Markdown templates under `prompts/` (keeping prompt content decoupled from runtime code) and SHALL compile a structured `ContextPackage` containing four explicit layers: (1) System Instructions, (2) Temporally Isolated Memory Card (Episodic + Semantic), (3) Structured Financial & Signal Summary, and (4) Evidence Pool ranked by `credibility_tier` weight (`1` highest .. `4` lowest) × exponential time decay × source diversity (capping any single source type at `<= 50%` when `>= 2` source types exist).

#### Scenario: Context compilation ranks diverse high-credibility evidence within character budget
- **WHEN** candidate evidence spans multiple source types and exceeds `MAX_CONTEXT_CHARS`
- **THEN** the Context Builder selects the highest-scoring diverse subset within budget, records both retained and pruned chunk metadata, and returns exact per-layer character counts

### Requirement: Persistent observable context snapshots for UI visualization and audit
Every compiled `ContextPackage` used in a research run SHALL be persisted to `context_snapshots` (linked to `run_id`, `company_id`, `as_of_date`, and optional `report_id`) recording layer sizes, budget utilization, retained evidence scores, pruned count, and prompt version so the workbench UI and evaluators can inspect exact model inputs.

#### Scenario: Context snapshot matches compiled layers and budget metrics
- **WHEN** a research run compiles context for `NVDA`
- **THEN** a `context_snapshots` row is stored with non-negative layer character counts whose sum stays within `budget_chars`
