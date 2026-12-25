-- 001_init.sql: Normalized 14-table schema for invest-research-agent v2 (PostgreSQL 16 + pgvector)

CREATE EXTENSION IF NOT EXISTS vector;

-- 1. companies
CREATE TABLE IF NOT EXISTS companies (
  id BIGSERIAL PRIMARY KEY,
  ticker TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  aliases JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_public BOOLEAN NOT NULL DEFAULT true,
  sector_tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  cik TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. sources
CREATE TABLE IF NOT EXISTS sources (
  id BIGSERIAL PRIMARY KEY,
  source_type TEXT NOT NULL,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  publisher_group TEXT,
  credibility_tier SMALLINT NOT NULL CHECK (credibility_tier BETWEEN 1 AND 4),
  role_label TEXT NOT NULL,
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_type, name)
);

-- 3. raw_items
CREATE TABLE IF NOT EXISTS raw_items (
  id BIGSERIAL PRIMARY KEY,
  source_id BIGINT NOT NULL REFERENCES sources(id) ON DELETE RESTRICT,
  external_id TEXT,
  content_hash TEXT UNIQUE NOT NULL,
  event_cluster_id TEXT,
  title TEXT NOT NULL,
  author TEXT,
  published_at TIMESTAMPTZ NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  url TEXT NOT NULL,
  body_text TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_raw_items_published_at ON raw_items (published_at DESC);
CREATE INDEX IF NOT EXISTS idx_raw_items_source_published ON raw_items (source_id, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_raw_items_event_cluster ON raw_items (event_cluster_id);

-- 4. evidence_chunks
CREATE TABLE IF NOT EXISTS evidence_chunks (
  id BIGSERIAL PRIMARY KEY,
  raw_item_id BIGINT NOT NULL REFERENCES raw_items(id) ON DELETE CASCADE,
  company_id BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  topic_tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  location_ref TEXT NOT NULL CHECK (length(trim(location_ref)) > 0),
  quote_text TEXT NOT NULL,
  char_start INT NOT NULL CHECK (char_start >= 0),
  char_end INT NOT NULL CHECK (char_end >= char_start),
  tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', coalesce(quote_text, ''))) STORED,
  embedding VECTOR(1536),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (raw_item_id, company_id, location_ref)
);

CREATE INDEX IF NOT EXISTS idx_evidence_chunks_tsv ON evidence_chunks USING GIN (tsv);
CREATE INDEX IF NOT EXISTS idx_evidence_chunks_company_raw ON evidence_chunks (company_id, raw_item_id);

-- 5. financial_metrics
CREATE TABLE IF NOT EXISTS financial_metrics (
  id BIGSERIAL PRIMARY KEY,
  company_id BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  metric_name TEXT NOT NULL,
  period_type TEXT NOT NULL CHECK (period_type IN ('FY', 'QTD', 'YTD', 'INSTANT')),
  fiscal_period TEXT NOT NULL,
  period_start DATE,
  period_end DATE NOT NULL,
  filed_date DATE,
  accepted_at TIMESTAMPTZ,
  disclosed_at TIMESTAMPTZ NOT NULL,
  value NUMERIC NOT NULL,
  unit TEXT NOT NULL,
  xbrl_tag TEXT,
  frame TEXT,
  filing_type TEXT,
  accession_no TEXT,
  is_amended BOOLEAN NOT NULL DEFAULT false,
  source_url TEXT,
  raw_item_id BIGINT REFERENCES raw_items(id) ON DELETE SET NULL,
  UNIQUE NULLS NOT DISTINCT (company_id, metric_name, period_type, period_start, period_end, accession_no)
);

CREATE INDEX IF NOT EXISTS idx_financial_metrics_lookup
  ON financial_metrics (company_id, metric_name, period_type, disclosed_at DESC);
CREATE INDEX IF NOT EXISTS idx_financial_metrics_period
  ON financial_metrics (company_id, metric_name, period_type, period_end DESC);

-- 6. people_timeline
CREATE TABLE IF NOT EXISTS people_timeline (
  id BIGSERIAL PRIMARY KEY,
  company_id BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  person_name TEXT NOT NULL,
  role TEXT,
  change_type TEXT NOT NULL,
  event_date DATE,
  disclosed_at TIMESTAMPTZ NOT NULL,
  evidence_tier SMALLINT NOT NULL CHECK (evidence_tier BETWEEN 1 AND 4),
  status TEXT NOT NULL DEFAULT 'confirmed',
  raw_item_id BIGINT REFERENCES raw_items(id) ON DELETE SET NULL,
  chunk_id BIGINT REFERENCES evidence_chunks(id) ON DELETE SET NULL,
  summary TEXT NOT NULL,
  source_url TEXT,
  UNIQUE NULLS NOT DISTINCT (company_id, person_name, change_type, event_date, raw_item_id)
);

CREATE INDEX IF NOT EXISTS idx_people_timeline_company_disclosed
  ON people_timeline (company_id, disclosed_at DESC);

-- 7. signals
CREATE TABLE IF NOT EXISTS signals (
  id BIGSERIAL PRIMARY KEY,
  signal_key TEXT UNIQUE NOT NULL,
  company_id BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  signal_type TEXT NOT NULL,
  as_of_date TIMESTAMPTZ NOT NULL,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  event_window_start TIMESTAMPTZ NOT NULL,
  event_window_end TIMESTAMPTZ NOT NULL,
  independent_source_count INT NOT NULL CHECK (independent_source_count >= 1),
  source_types JSONB NOT NULL DEFAULT '[]'::jsonb,
  best_credibility_tier SMALLINT NOT NULL CHECK (best_credibility_tier BETWEEN 1 AND 4),
  confidence NUMERIC(4, 3) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  status TEXT NOT NULL DEFAULT 'active',
  what_happened TEXT NOT NULL,
  why_follow_up TEXT NOT NULL,
  counter_evidence TEXT NOT NULL,
  evidence_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_signals_company_as_of ON signals (company_id, as_of_date DESC);

-- 8. reports
CREATE TABLE IF NOT EXISTS reports (
  id BIGSERIAL PRIMARY KEY,
  company_id BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  as_of_date TIMESTAMPTZ NOT NULL,
  model_id TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  markdown_content TEXT NOT NULL,
  report_path TEXT,
  verification_status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reports_company_as_of ON reports (company_id, as_of_date DESC);

-- 9. verification_logs
CREATE TABLE IF NOT EXISTS verification_logs (
  id BIGSERIAL PRIMARY KEY,
  report_id BIGINT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  total_claims INT NOT NULL,
  cited_claims INT NOT NULL,
  citation_coverage NUMERIC(5, 4) NOT NULL,
  total_quotes INT NOT NULL,
  verified_quotes INT NOT NULL,
  quote_pass_rate NUMERIC(5, 4) NOT NULL,
  total_numbers INT NOT NULL,
  verified_numbers INT NOT NULL,
  numeric_pass_rate NUMERIC(5, 4) NOT NULL,
  tier_violations INT NOT NULL DEFAULT 0,
  blocked_samples JSONB NOT NULL DEFAULT '[]'::jsonb,
  details JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_verification_logs_report_id ON verification_logs (report_id, verified_at DESC);

-- 10. ingest_runs
CREATE TABLE IF NOT EXISTS ingest_runs (
  id BIGSERIAL PRIMARY KEY,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  mode TEXT NOT NULL DEFAULT 'incremental',
  companies JSONB NOT NULL DEFAULT '[]'::jsonb,
  sources_run JSONB NOT NULL DEFAULT '[]'::jsonb,
  items_fetched INT NOT NULL DEFAULT 0,
  items_inserted INT NOT NULL DEFAULT 0,
  items_deduped INT NOT NULL DEFAULT 0,
  chunks_created INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running',
  error_summary TEXT
);

-- 11. tool_traces
CREATE TABLE IF NOT EXISTS tool_traces (
  id BIGSERIAL PRIMARY KEY,
  run_id UUID NOT NULL,
  report_id BIGINT REFERENCES reports(id) ON DELETE SET NULL,
  tool_name TEXT NOT NULL,
  input_args JSONB NOT NULL,
  effective_args JSONB,
  output_summary TEXT,
  output_chars INT NOT NULL DEFAULT 0,
  structured_output JSONB,
  latency_ms INT NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  is_error BOOLEAN NOT NULL DEFAULT false,
  blocked_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tool_traces_run_id ON tool_traces (run_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tool_traces_report_id ON tool_traces (report_id);

-- 12. episodic_memory
CREATE TABLE IF NOT EXISTS episodic_memory (
  id BIGSERIAL PRIMARY KEY,
  company_id BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  report_id BIGINT REFERENCES reports(id) ON DELETE SET NULL,
  as_of_date TIMESTAMPTZ NOT NULL,
  memory_type TEXT NOT NULL DEFAULT 'report_snapshot',
  key_hypotheses JSONB NOT NULL DEFAULT '[]'::jsonb,
  watched_signals JSONB NOT NULL DEFAULT '[]'::jsonb,
  thesis_summary TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_episodic_memory_company_as_of ON episodic_memory (company_id, as_of_date DESC);

-- 13. semantic_memory
CREATE TABLE IF NOT EXISTS semantic_memory (
  id BIGSERIAL PRIMARY KEY,
  scope TEXT NOT NULL,
  company_id BIGINT REFERENCES companies(id) ON DELETE CASCADE,
  memory_key TEXT NOT NULL,
  memory_value JSONB NOT NULL,
  confidence NUMERIC(4, 3) NOT NULL DEFAULT 1.0 CHECK (confidence >= 0 AND confidence <= 1),
  source_note TEXT,
  valid_from TIMESTAMPTZ NOT NULL DEFAULT '1970-01-01T00:00:00Z',
  valid_to TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (scope, company_id, memory_key, valid_from)
);

CREATE INDEX IF NOT EXISTS idx_semantic_memory_lookup
  ON semantic_memory (scope, company_id, valid_from, valid_to);

-- 14. context_snapshots (observable Context Builder inspection & audit)
CREATE TABLE IF NOT EXISTS context_snapshots (
  id BIGSERIAL PRIMARY KEY,
  run_id UUID NOT NULL,
  report_id BIGINT REFERENCES reports(id) ON DELETE SET NULL,
  company_id BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  as_of_date TIMESTAMPTZ NOT NULL,
  prompt_version TEXT NOT NULL,
  budget_chars INT NOT NULL,
  total_chars INT NOT NULL,
  system_chars INT NOT NULL,
  memory_chars INT NOT NULL,
  financial_chars INT NOT NULL,
  evidence_chars INT NOT NULL,
  retained_chunks JSONB NOT NULL DEFAULT '[]'::jsonb,
  pruned_count INT NOT NULL DEFAULT 0,
  layer_breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_context_snapshots_company_as_of
  ON context_snapshots (company_id, as_of_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_context_snapshots_run_id
  ON context_snapshots (run_id);
