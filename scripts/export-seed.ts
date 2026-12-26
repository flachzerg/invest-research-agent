import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { loadConfig } from "../src/config.js";
import { createPool } from "../src/modules/data-engine/storage/pool.js";

interface TableExportSpec {
  table: string;
  columns: string[];
  /** PostgreSQL DATE columns cast via ::text to prevent JS local-timezone midnight shifts */
  dateColumns?: string[];
  hasSerialId: boolean;
}

const TABLES_IN_FK_ORDER: TableExportSpec[] = [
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
    dateColumns: ["period_start", "period_end", "filed_date"],
    hasSerialId: true,
  },
  {
    table: "people_timeline",
    columns: [
      "id", "company_id", "person_name", "role", "change_type", "event_date",
      "disclosed_at", "evidence_tier", "status", "raw_item_id", "chunk_id", "summary", "source_url",
    ],
    dateColumns: ["event_date"],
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

function normalizeExportValue(table: string, col: string, val: unknown): unknown {
  if (table === "reports" && col === "report_path" && typeof val === "string" && val.trim()) {
    const cwd = process.cwd();
    const rel = path.isAbsolute(val) ? path.relative(cwd, val) : val;
    return rel.split(path.sep).join("/");
  }
  return val;
}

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
      "-- Restore safely into an empty database via: pnpm db:restore-seed",
      "-- To overwrite an existing database explicitly: pnpm db:restore-seed -- --force",
      "",
    ];

    const summary: Record<string, number> = {};
    for (const spec of TABLES_IN_FK_ORDER) {
      const dateSet = new Set(spec.dateColumns ?? []);
      const selectExprs = spec.columns.map((c) => (dateSet.has(c) ? `${c}::text AS ${c}` : c)).join(", ");
      const colList = spec.columns.join(", ");
      // Group identical cross-company chunk text adjacently so gzip's 32KB LZ77 window deduplicates losslessly
      const orderBy =
        spec.table === "evidence_chunks" ? "raw_item_id ASC, char_start ASC, company_id ASC, id ASC" : "id ASC";
      const res = await pool.query<Record<string, unknown>>(
        `SELECT ${selectExprs} FROM ${spec.table} ORDER BY ${orderBy}`,
      );
      summary[spec.table] = res.rows.length;
      if (res.rows.length === 0) continue;

      lines.push(`-- Table: ${spec.table} (${res.rows.length} rows)`);
      if (spec.table === "evidence_chunks") {
        // Hybrid exact export: derive quote_text via substr(raw_items.body_text, ...) wherever Unicode
        // codepoint offsets match JS UTF-16 offsets (99.9% of rows), and emit literal quote_text for
        // the rare emoji/surrogate-pair rows so restore is 100% byte-for-byte lossless AND compact.
        const ecRes = await pool.query<{
          id: string;
          raw_item_id: string;
          company_id: string;
          topic_tags: unknown;
          location_ref: string;
          quote_text: string;
          char_start: number;
          char_end: number;
          created_at: Date;
          can_derive: boolean;
        }>(
          `SELECT ec.id, ec.raw_item_id, ec.company_id, ec.topic_tags, ec.location_ref,
                  ec.quote_text, ec.char_start, ec.char_end, ec.created_at,
                  (substr(r.body_text, ec.char_start + 1, ec.char_end - ec.char_start) = ec.quote_text) AS can_derive
           FROM evidence_chunks ec
           JOIN raw_items r ON r.id = ec.raw_item_id
           ORDER BY ec.raw_item_id ASC, ec.char_start ASC, ec.company_id ASC, ec.id ASC`,
        );
        const derivable = ecRes.rows.filter((r) => r.can_derive);
        const literal = ecRes.rows.filter((r) => !r.can_derive);
        const batchSize = 400;
        for (let i = 0; i < derivable.length; i += batchSize) {
          const slice = derivable.slice(i, i + batchSize);
          const valueTuples = slice.map(
            (row) =>
              `  (${sqlLiteral(row.id)}::bigint, ${sqlLiteral(row.raw_item_id)}::bigint, ${sqlLiteral(row.company_id)}::bigint, ${sqlLiteral(row.topic_tags)}, ${sqlLiteral(row.location_ref)}, ${sqlLiteral(row.char_start)}::int, ${sqlLiteral(row.char_end)}::int, ${sqlLiteral(row.created_at)}::timestamptz)`,
          );
          lines.push(
            `INSERT INTO evidence_chunks (id, raw_item_id, company_id, topic_tags, location_ref, quote_text, char_start, char_end, created_at)`,
          );
          lines.push(
            `SELECT v.id, v.raw_item_id, v.company_id, v.topic_tags, v.location_ref, substr(r.body_text, v.char_start + 1, v.char_end - v.char_start), v.char_start, v.char_end, v.created_at`,
          );
          lines.push(`FROM (VALUES`);
          lines.push(`${valueTuples.join(",\n")}`);
          lines.push(`) AS v(id, raw_item_id, company_id, topic_tags, location_ref, char_start, char_end, created_at)`);
          lines.push(`JOIN raw_items r ON r.id = v.raw_item_id;`);
        }
        if (literal.length > 0) {
          const valueTuples = literal.map(
            (row) =>
              `  (${sqlLiteral(row.id)}, ${sqlLiteral(row.raw_item_id)}, ${sqlLiteral(row.company_id)}, ${sqlLiteral(row.topic_tags)}, ${sqlLiteral(row.location_ref)}, ${sqlLiteral(row.quote_text)}, ${sqlLiteral(row.char_start)}, ${sqlLiteral(row.char_end)}, ${sqlLiteral(row.created_at)})`,
          );
          lines.push(`INSERT INTO evidence_chunks (${colList}) VALUES`);
          lines.push(`${valueTuples.join(",\n")};`);
        }
      } else {
        const batchSize = 50;
        for (let i = 0; i < res.rows.length; i += batchSize) {
          const slice = res.rows.slice(i, i + batchSize);
          const valueTuples = slice.map(
            (row) =>
              `  (${spec.columns
                .map((c) => sqlLiteral(normalizeExportValue(spec.table, c, row[c])))
                .join(", ")})`,
          );
          lines.push(`INSERT INTO ${spec.table} (${colList}) VALUES`);
          lines.push(`${valueTuples.join(",\n")};`);
        }
      }
      if (spec.hasSerialId) {
        lines.push(
          `SELECT setval(pg_get_serial_sequence('${spec.table}', 'id'), COALESCE((SELECT MAX(id) FROM ${spec.table}), 1), true);`,
        );
      }
      lines.push("");
    }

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
