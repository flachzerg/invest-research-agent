## Purpose

Defines the six framework-independent deterministic research tools, temporal cutoff guardrails, DB-grounded valuation model, and structured `tool_traces` recorder decoupled from any specific LLM runtime.

## ADDED Requirements

### Requirement: Six deterministic research tools with grounded valuation
The Tools module SHALL provide six pure TypeScript/SQL research capabilities with zero dependency on `pi-*`:
1. `query_financials`: SQL financial trends (`disclosed_at <= as_of_date`) with explicit `dataGap` reporting for non-public companies.
2. `search_evidence`: SQL full-text + ranked diverse evidence search (`published_at <= as_of_date`).
3. `get_people_changes`: executive/researcher timeline (`disclosed_at <= as_of_date`).
4. `get_signals`: active signals with secondary `evidence_refs` timestamp validation (`as_of_date <= cutoff`).
5. `verify_quote`: chunk-bounded (`[char_start, char_end)`) verbatim quote check using Unicode whitespace normalization only.
6. `run_valuation_model`: deterministic bull/base/bear scenario calculator grounding public-company base revenue in `financial_metrics.id` (`disclosed_at <= as_of_date`) and non-public-company assumptions in `evidence_chunks.id` (`published_at <= as_of_date`).

#### Scenario: Public-company valuation reads base revenue strictly from PostgreSQL
- **WHEN** `run_valuation_model` executes for `NVDA` with a valid pre-cutoff `base_revenue_metric_id`
- **THEN** the calculator computes bull, base, and bear projections deterministically from the DB value and echoes full provenance
- **AND** a post-cutoff or unknown `metric_id` returns a structured validation error

### Requirement: Two-layer temporal guardrail and structured trace persistence
Every tool execution SHALL enforce the session `as_of_date`:
1. Any explicit temporal parameter (`as_of_date`, `until`) exceeding `session.asOfDate` SHALL be blocked before execution and logged in `tool_traces` with a non-null `blocked_reason`.
2. Any omitted temporal parameter SHALL be normalized to `session.asOfDate` in `effective_args` before executing SQL.
3. Every call SHALL persist `input_args`, `effective_args`, truncated `output_summary`, `output_chars`, un-truncated `structured_output`, `latency_ms`, `is_error`, and `blocked_reason` to `tool_traces`.

#### Scenario: Explicit future query is blocked and traced
- **WHEN** a tool invocation supplies `until = 2026-12-01T00:00:00Z` inside a session locked to `as_of_date = 2026-06-01T23:59:59Z`
- **THEN** the guardrail blocks execution before SQL runs and persists a `tool_traces` row with `blocked_reason` populated
