## Purpose

Defines the framework-independent Memory System managing Working, Episodic, and temporally versioned Semantic memory shared across ingestion, signals, context compilation, Pi runtime, and the web workbench.

## ADDED Requirements

### Requirement: Three-tier memory contract decoupled from agent runtime
The Memory System SHALL implement three distinct, inspectable memory tiers with zero dependency on any LLM runtime package:
1. **Working Memory**: structured research state (`outline`, `collectedChunkIds`, `financialSnapshot`, `valuationOutputs`, `openConflicts`, `toolCallCount`) serializable to JSON so the Pi runtime can persist and reconstruct it along active session branches.
2. **Episodic Memory**: immutable PostgreSQL snapshots (`episodic_memory`) queried strictly with `as_of_date < current_as_of_date` and written after report verification with structured `thesis_summary`, `key_hypotheses`, and `watched_signals`.
3. **Semantic Memory**: temporally versioned PostgreSQL records (`semantic_memory` with `valid_from` and `valid_to`) storing company aliases, key people maps, credibility overrides, and false-positive filter rules queried strictly with `valid_from <= as_of_date AND (valid_to IS NULL OR valid_to > as_of_date)`.

#### Scenario: Point-in-time isolation across Episodic and Semantic memory
- **WHEN** memory is loaded for a company at `as_of_date = T1` while newer `episodic_memory` and `semantic_memory` entries exist with timestamps `T2 > T1`
- **THEN** only historical `episodic_memory` (`< T1`) and temporally active `semantic_memory` (`valid_from <= T1 < valid_to`) are returned

#### Scenario: New semantic rule or episodic snapshot persists with provenance
- **WHEN** a verified report completes or a new filter/alias rule is recorded for `as_of_date`
- **THEN** a new immutable row is written with explicit temporal bounds (`as_of_date` or `valid_from`) without mutating historical snapshots
