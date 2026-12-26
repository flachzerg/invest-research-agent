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

const BUSINESS_DATA_TABLES = ["raw_items", "evidence_chunks", "financial_metrics", "signals", "reports", "ingest_runs"] as const;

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

    // 2. Refuse to overwrite an existing database with business data unless --force is explicitly passed.
    const existingCounts: Record<string, number> = {};
    let totalBusinessRows = 0;
    for (const tbl of BUSINESS_DATA_TABLES) {
      const r = await pool.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM ${tbl}`);
      existingCounts[tbl] = r.rows[0]!.c;
      totalBusinessRows += r.rows[0]!.c;
    }

    if (totalBusinessRows > 0 && !forceOverwrite) {
      throw new Error(
        `Refusing to overwrite non-empty database (${JSON.stringify(existingCounts)}). ` +
          `Run on an empty database or pass "-- --force" explicitly: pnpm db:restore-seed -- --force`,
      );
    }

    // 3. Restore atomically inside a single transaction without CASCADE side effects on external tables.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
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
