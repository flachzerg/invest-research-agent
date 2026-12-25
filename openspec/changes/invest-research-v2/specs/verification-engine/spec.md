## Purpose

Defines the zero-LLM deterministic Verification Engine that audits generated research reports for citations, three-tier attribution tags, chunk-bounded verbatim quotes, DB-grounded numeric accuracy, and Tier-4 evidence hierarchy.

## ADDED Requirements

### Requirement: Deterministic multi-check report verification and appendix rendering
The Verification Engine SHALL run independently of any LLM runtime against a persisted `reports` row and SHALL verify:
1. **Citation & temporal validity**: every factual claim carries valid `[ev:<chunk_id>]`, `[fin:<metric_id>]`, or `[val:<case>]` tokens resolving to pre-cutoff DB or `tool_traces` records.
2. **Chunk-bounded verbatim quotes**: every direct quote paired with `[ev:<id>]` matches verbatim inside `[char_start, char_end)` using Unicode whitespace normalization only; unmatched quotes are replaced with `[已拦截未核实引语 — 见自查表]` and recorded in `blocked_samples`.
3. **Financial & valuation numeric reconciliation**: financial/valuation figures match PostgreSQL `financial_metrics`, SQL `yoy_pct`/`qoq_pct`, or un-truncated `tool_traces.structured_output` within `<= 0.5%` relative or `<= 0.05pp`.
4. **Tier-4 evidence hierarchy**: any claim tagged `[事实-官方披露]` backed exclusively by Tier 4 sources increments `tier_violations` and is downgraded to `[未证实线索-仅社区来源]`.
5. **Audit table & Evidence Appendix**: appends a standardized **幻觉自查统计** table and resolved **证据附录** (`[Source Name, YYYY-MM-DD, Locator](URL)`), updates `reports.verification_status`, and inserts `verification_logs`.

#### Scenario: Fabricated quote, invented metric, and mislabeled Tier-4 rumor are all caught
- **WHEN** the Verifier audits a report containing an altered quote, an ungrounded revenue figure, and a Tier-4 community lead tagged `[事实-官方披露]`
- **THEN** the Verifier quarantines the quote, flags the numeric mismatch, downgrades the Tier-4 tag, persists structured diagnostics into `verification_logs`, and appends the audit table and evidence appendix
