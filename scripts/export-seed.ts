import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { loadConfig } from "../src/config.js";
import { createPool } from "../src/modules/data-engine/storage/pool.js";

const TABLES_IN_FK_ORDER: Array<{ table: string; columns: string[]; hasSerialId: boolean }> = [
  {
    table: "companies",
    columns: ["id", "ticker", "name", "aliases", "is_public", "sector_tags", "cik", "created_at", "updated_at"],
    hasSerialId: true,
  },
  {
    table: "sources",
    columns: ["id", "source_type", "name", "url", "publisher_group", "credibility_tier", "role_label", "config", "enabled", "created_at"],
    hasSerialId: true,
  },
  {
    table: "raw_items",
    columns: ["id", "source_id", "external_id", "content_hash", "event_cluster_id", "title", "author", "published_at", "fetched_at", "url", "body_text", "metadata"],
    hasSerialId: true,
  },
  {
    // Exclude GENERATED ALWAYS column `tsv` and unused NULL `embedding`
    table: "evidence_chunks",
    columns: ["id", "raw_item_id", "company_id", "topic_tags", "location_ref", "quote_text", "char_start", "char_end", "created_at"],
    hasSerialId: true,
  },
  {
    table: "financial_metrics",
    columns: [
      "id", "company_id", "metric_name", "period_type", "fiscal_period", "period_start", "period_end",
      "filed_date", "accepted_at", "disclosed_at", "value", "unit", "xbrl_tag", "frame",
      "filing_type", "accession_no", "is_amended", "source_url", "raw_item_id",
    ],
    hasSerialId: true,
  },
  {
    table: "people_timeline",
    columns: [
      "id", "company_id", "person_name", "role", "change_type", "event_date",
      "disclosed_at", "evidence_tier", "status", "raw_item_id", "chunk_id", "summary", "source_url",
    ],
    hasSerialId: true,
  },
  {
    table: "signals",
    columns: [
      "id", "signal_key", "company_id", "signal_type", "as_of_date", "detected_at",
      "event_window_start", "event_window_end", "independent_source_count", "source_types",
      "best_credibility_tier", "confidence", "status", "what_happened", "why_follow_up",
      "counter_evidence", "evidence_refs", "metadata",
    ],
    hasSerialId: true,
  },
  {
    table: "reports",
    columns: ["id", "company_id", "as_of_date", "model_id", "prompt_version", "markdown_content", "report_path", "verification_status", "created_at"],
    hasSerialId: true,
  },
  {
    table: "verification_logs",
    columns: [
      "id", "report_id", "verified_at", "total_claims", "cited_claims", "citation_coverage",
      "total_quotes", "verified_quotes", "quote_pass_rate", "total_numbers", "verified_numbers",
      "numeric_pass_rate", "tier_violations", "blocked_samples", "details",
    ],
    hasSerialId: true,
  },
  {
    table: "ingest_runs",
    columns: [
      "id", "started_at", "finished_at", "mode", "companies", "sources_run",
      "items_fetched", "items_inserted", "items_deduped", "chunks_created", "status", "error_summary",
    ],
    hasSerialId: true,
  },
  {
    table: "tool_traces",
    columns: [
      "id", "run_id", "report_id", "tool_name", "input_args", "effective_args",
      "output_summary", "output_chars", "structured_output", "latency_ms", "is_error", "blocked_reason", "created_at",
    ],
    hasSerialId: true,
  },
  {
    table: "episodic_memory",
    columns: ["id", "company_id", "report_id", "as_of_date", "memory_type", "key_hypotheses", "watched_signals", "thesis_summary", "created_at"],
    hasSerialId: true,
  },
  {
    table: "semantic_memory",
    columns: ["id", "scope", "company_id", "memory_key", "memory_value", "confidence", "source_note", "valid_from", "valid_to", "updated_at"],
    hasSerialId: true,
  },
  {
    table: "context_snapshots",
    columns: [
      "id", "run_id", "report_id", "company_id", "as_of_date", "prompt_version",
      "budget_chars", "total_chars", "system_chars", "memory_chars", "financial_chars",
      "evidence_chars", "retained_chunks", "pruned_count", "layer_breakdown", "created_at",
    ],
    hasSerialId: true,
  },
];

function sqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "boolean") return val ? "TRUE" : "FALSE";
  if (typeof val === "number") return Number.isFinite(val) ? String(val) : "NULL";
  if (val instanceof Date) return `'${val.toISOString()}'`;
  if (typeof val === "object") {
    const json = JSON.stringify(val).replace(/'/g, "''");
    return `'${json}'::jsonb`;
  }
  return `'${String(val).replace(/'/g, "''")}'`;
}

async function main() {
  const cfg = loadConfig();
  const pool = createPool(cfg.databaseUrl);
  const outPath = path.resolve(process.cwd(), "data", "seed.sql.gz");

  try {
    const lines: string[] = [
      "-- Reproducible real multi-source sample database snapshot for invest-research-agent",
      `-- Generated at ${new Date().toISOString()} from PostgreSQL 16 (6 companies, 8 source types, incremental ingest_runs, 4-week signals, verified reports)`,
      "-- Restore via: pnpm db:restore-seed (or gunzip -c data/seed.sql.gz | psql \"$DATABASE_URL\")",
      "",
      "BEGIN;",
      "TRUNCATE TABLE context_snapshots, semantic_memory, episodic_memory, tool_traces, ingest_runs, verification_logs, reports, signals, people_timeline, financial_metrics, evidence_chunks, raw_items, sources, companies RESTART IDENTITY CASCADE;",
      "",
    ];

    const summary: Record<string, number> = {};
    for (const spec of TABLES_IN_FK_ORDER) {
      const colList = spec.columns.join(", ");
      const res = await pool.query<Record<string, unknown>>(
        `SELECT ${colList} FROM ${spec.table} ORDER BY id ASC`,
      );
      summary[spec.table] = res.rows.length;
      if (res.rows.length === 0) continue;

      lines.push(`-- Table: ${spec.table} (${res.rows.length} rows)`);
      const batchSize = spec.table === "evidence_chunks" ? 250 : 50;
      for (let i = 0; i < res.rows.length; i += batchSize) {
        const slice = res.rows.slice(i, i + batchSize);
        const valueTuples = slice.map(
          (row) => `  (${spec.columns.map((c) => sqlLiteral(row[c])).join(", ")})`,
        );
        lines.push(`INSERT INTO ${spec.table} (${colList}) VALUES`);
        lines.push(`${valueTuples.join(",\n")};`);
      }
      if (spec.hasSerialId) {
        lines.push(
          `SELECT setval(pg_get_serial_sequence('${spec.table}', 'id'), COALESCE((SELECT MAX(id) FROM ${spec.table}), 1), true);`,
        );
      }
      lines.push("");
    }

    lines.push("COMMIT;");
    lines.push("");

    const rawSql = lines.join("\n");
    const gz = gzipSync(Buffer.from(rawSql, "utf8"), { level: 9 });
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, gz);
    console.log(
      JSON.stringify(
        {
          outPath,
          rawBytes: Buffer.byteLength(rawSql, "utf8"),
          compressedBytes: gz.length,
          summary,
        },
        null,
        2,
      ),
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
