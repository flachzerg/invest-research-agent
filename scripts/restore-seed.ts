import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { loadConfig } from "../src/config.js";
import { runMigrations } from "../src/modules/data-engine/storage/migrate.js";
import { createPool } from "../src/modules/data-engine/storage/pool.js";

const APP_TABLES_REVERSE_FK = [
  "context_snapshots",
  "semantic_memory",
  "episodic_memory",
  "tool_traces",
  "ingest_runs",
  "verification_logs",
  "reports",
  "signals",
  "people_timeline",
  "financial_metrics",
  "evidence_chunks",
  "raw_items",
  "sources",
  "companies",
] as const;

const ZERO_ROW_APP_TABLES = [
  "raw_items",
  "evidence_chunks",
  "financial_metrics",
  "people_timeline",
  "signals",
  "reports",
  "verification_logs",
  "ingest_runs",
  "tool_traces",
  "episodic_memory",
  "context_snapshots",
] as const;

const BASELINE_COMPANY_TICKERS = ["NVDA", "MSFT", "META", "GOOGL", "TSM", "OPENAI"] as const;

const BASELINE_SOURCE_PAIRS = [
  "sec_edgar::SEC EDGAR",
  "rss::NVIDIA Official Blog",
  "rss::OpenAI News",
  "rss::Microsoft Official Blog",
  "rss::Google DeepMind Blog",
  "rss::Meta Engineering Blog",
  "rss::SemiAnalysis Newsletter",
  "podcast::Dwarkesh Podcast",
  "youtube::YouTube Official & Tech Channels",
  "twitter_x::Twitter/X Public Snapshots",
  "hacker_news::Hacker News Algolia",
  "reddit::Reddit Tech Communities",
  "arxiv::arXiv Research Papers",
] as const;

const BASELINE_SEMANTIC_NOTES = [
  "Baseline company entity aliases seed",
  "Baseline leadership map",
  "Baseline signal quality policy",
] as const;

async function main() {
  const args = new Set(process.argv.slice(2));
  const forceOverwrite = args.has("--force") || args.has("--overwrite");

  // 1. Validate snapshot presence and integrity BEFORE touching or migrating the target database.
  const gzPath = path.resolve(process.cwd(), "data", "seed.sql.gz");
  const plainPath = path.resolve(process.cwd(), "data", "seed.sql");
  let sqlText: string;
  let restoredFrom: string;

  if (existsSync(gzPath)) {
    sqlText = gunzipSync(await readFile(gzPath)).toString("utf8");
    restoredFrom = gzPath;
  } else if (existsSync(plainPath)) {
    sqlText = await readFile(plainPath, "utf8");
    restoredFrom = plainPath;
  } else {
    throw new Error(`No seed snapshot found at ${gzPath} or ${plainPath}. Nothing was modified.`);
  }
  if (!sqlText.includes("INSERT INTO companies")) {
    throw new Error(`Snapshot at ${restoredFrom} appears invalid or incomplete. Nothing was modified.`);
  }

  const cfg = loadConfig();
  const pool = createPool(cfg.databaseUrl);

  try {
    await runMigrations(pool);

    // 2. Lock all 14 application tables inside a single transaction BEFORE checking for existing data,
    //    closing the TOCTOU window and ensuring atomic rollback if any user/runtime data is detected.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`LOCK TABLE ${APP_TABLES_REVERSE_FK.join(", ")} IN ACCESS EXCLUSIVE MODE`);

      if (!forceOverwrite) {
        const nonEmptyDetails: Record<string, number> = {};

        for (const tbl of ZERO_ROW_APP_TABLES) {
          const r = await client.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM ${tbl}`);
          if (r.rows[0]!.c > 0) nonEmptyDetails[tbl] = r.rows[0]!.c;
        }

        // Also detect customized/extra rows in migration-seeded baseline tables (companies, sources, semantic_memory)
        const customCompanies = await client.query<{ c: number }>(
          `SELECT COUNT(*)::int AS c
           FROM companies
           WHERE NOT (ticker = ANY($1::text[])) OR updated_at > created_at`,
          [Array.from(BASELINE_COMPANY_TICKERS)],
        );
        if (customCompanies.rows[0]!.c > 0) {
          nonEmptyDetails.custom_companies = customCompanies.rows[0]!.c;
        }

        const customSources = await client.query<{ c: number }>(
          `SELECT COUNT(*)::int AS c
           FROM sources
           WHERE NOT ((source_type || '::' || name) = ANY($1::text[])) OR enabled = false`,
          [Array.from(BASELINE_SOURCE_PAIRS)],
        );
        if (customSources.rows[0]!.c > 0) {
          nonEmptyDetails.custom_sources = customSources.rows[0]!.c;
        }

        const customSemantic = await client.query<{ c: number }>(
          `SELECT COUNT(*)::int AS c
           FROM semantic_memory
           WHERE NOT (
             source_note = ANY($1::text[])
             AND valid_from = '1970-01-01T00:00:00Z'::timestamptz
             AND valid_to IS NULL
           )`,
          [Array.from(BASELINE_SEMANTIC_NOTES)],
        );
        if (customSemantic.rows[0]!.c > 0) {
          nonEmptyDetails.custom_semantic_memory = customSemantic.rows[0]!.c;
        }

        if (Object.keys(nonEmptyDetails).length > 0) {
          throw new Error(
            `Refusing to overwrite non-empty database (${JSON.stringify(nonEmptyDetails)}). ` +
              `Run on an empty database or pass "-- --force" explicitly: pnpm db:restore-seed -- --force`,
          );
        }
      }

      await client.query(`TRUNCATE TABLE ${APP_TABLES_REVERSE_FK.join(", ")} RESTART IDENTITY`);
      await client.query(sqlText);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const counts: Record<string, number> = {};
    for (const tbl of [
      "companies",
      "sources",
      "raw_items",
      "evidence_chunks",
      "financial_metrics",
      "people_timeline",
      "signals",
      "reports",
      "verification_logs",
      "ingest_runs",
    ]) {
      const r = await pool.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM ${tbl}`);
      counts[tbl] = r.rows[0]!.c;
    }
    console.log(JSON.stringify({ ok: true, restoredFrom, forceOverwrite, counts }, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
