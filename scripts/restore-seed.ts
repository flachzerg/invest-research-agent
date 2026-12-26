import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { loadConfig } from "../src/config.js";
import { runMigrations } from "../src/modules/data-engine/storage/migrate.js";
import { createPool } from "../src/modules/data-engine/storage/pool.js";

async function main() {
  const cfg = loadConfig();
  const pool = createPool(cfg.databaseUrl);
  const gzPath = path.resolve(process.cwd(), "data", "seed.sql.gz");
  const plainPath = path.resolve(process.cwd(), "data", "seed.sql");

  try {
    await runMigrations(pool);
    let sqlText: string;
    let restoredFrom: string;
    if (existsSync(gzPath)) {
      sqlText = gunzipSync(await readFile(gzPath)).toString("utf8");
      restoredFrom = gzPath;
    } else if (existsSync(plainPath)) {
      sqlText = await readFile(plainPath, "utf8");
      restoredFrom = plainPath;
    } else {
      throw new Error(`No seed snapshot found at ${gzPath} or ${plainPath}`);
    }

    await pool.query(sqlText);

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
    console.log(JSON.stringify({ ok: true, restoredFrom, counts }, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
