## Purpose

Defines the framework-independent Data Engine covering normalized PostgreSQL 16 (+ pgvector) storage, pluggable multi-source ingestion across core and extension sources, SQL-driven financial trend calculation, and four-type signal detection.

## ADDED Requirements

### Requirement: Normalized PostgreSQL 16 schema with temporal cutoffs
The Data Engine SHALL maintain 14 normalized PostgreSQL 16 (`pgvector`) tables (`companies`, `sources`, `raw_items`, `evidence_chunks`, `financial_metrics`, `people_timeline`, `signals`, `reports`, `verification_logs`, `ingest_runs`, `tool_traces`, `episodic_memory`, `semantic_memory`, `context_snapshots`) with primary keys, foreign keys, check constraints, full-text GIN index (`tsv`), and SQL-enforced `as_of_date` temporal truncation (`published_at <= :as_of_date`, `disclosed_at <= :as_of_date`, `as_of_date <= :as_of_date`, `valid_from <= :as_of_date < valid_to`).

#### Scenario: Idempotent migration and six-company baseline seed
- **WHEN** database migration runs twice sequentially against PostgreSQL 16 with `pgvector`
- **THEN** all 14 tables, indexes, and 6 baseline companies (`NVDA`, `MSFT`, `META`, `GOOGL`, `TSM`, plus non-public `OPENAI`) exist cleanly with zero duplicate rows

#### Scenario: SQL temporal cutoff excludes future disclosures and evidence
- **WHEN** financial trends, evidence search, people changes, or signals are queried at `as_of_date = T1` while newer records exist at `T2 > T1`
- **THEN** SQL queries return exclusively records whose `published_at` or `disclosed_at` is on or before `T1`

### Requirement: Pluggable zero-cost multi-source ingestion with idempotent chunking
The Data Engine SHALL provide a uniform `SourceAdapter` contract supporting core sources (Podcast RSS/transcript, YouTube RSS/transcript, Twitter/X public/snapshot) and extension sources (SEC EDGAR, Official Blogs/Substack RSS, Hacker News Algolia, Reddit RSS, arXiv), isolating per-source failures (`partial_success`), deduplicating `raw_items` by `content_hash`, upserting `financial_metrics` by natural period/filing key, and generating `evidence_chunks` satisfying `body_text.slice(char_start, char_end) === quote_text` with non-empty `location_ref`.

#### Scenario: Repeated ingestion preserves exact row counts
- **WHEN** ingestion runs twice consecutively over unchanged upstream data
- **THEN** the second `ingest_runs` entry records `items_inserted = 0` and unchanged totals across `raw_items`, `evidence_chunks`, `financial_metrics`, and `people_timeline`

#### Scenario: Non-public company skips SEC cleanly while collecting public sources
- **WHEN** ingestion executes for `OPENAI` (`is_public = false`)
- **THEN** the SEC EDGAR adapter skips `OPENAI` cleanly while non-SEC adapters collect and chunk public evidence

### Requirement: SQL financial analytics and four-type signal engine
The Data Engine SHALL compute `YoY` and `QoQ` financial trends deterministically in SQL (deduplicating restated filings per `(metric_name, period_type, period_end)` and partitioning `LAG()` strictly by `(metric_name, period_type)`), and SHALL support four deterministic signal detectors (`attention_spike`, `people_org_change`, `sentiment_shift`, `management_tone_shift`) populating `what_happened`, `why_follow_up`, `counter_evidence`, `independent_source_count`, `best_credibility_tier` (`MIN(credibility_tier)`), `confidence` (Tier 4 community-only capped at `<= 0.45`), and pre-cutoff validated `evidence_refs`.

#### Scenario: QTD and YTD financial facts remain strictly separated in SQL trends
- **WHEN** `financial_metrics` holds both `QTD` and `YTD` revenue rows sharing the same `period_end`
- **THEN** SQL computes `qoq_pct` strictly across consecutive `QTD` rows and `yoy_pct` across matching `QTD` or `FY` rows

#### Scenario: Multi-source corroboration raises confidence above single Tier-4 lead
- **WHEN** a detected change is backed by a Tier 1 or Tier 2 source plus a community source
- **THEN** `independent_source_count >= 2` and `confidence` exceeds any signal backed solely by Tier 4 sources (capped `<= 0.45`)
