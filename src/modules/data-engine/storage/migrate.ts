import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export async function runMigrations(
  pool: Pool,
  sqlDir: string = path.resolve(process.cwd(), "sql"),
): Promise<MigrationResult> {
  const extCheck = await pool.query<{ name: string }>(
    "SELECT name FROM pg_available_extensions WHERE name = 'vector'",
  );
  if (extCheck.rows.length === 0) {
    throw new Error(
      "PostgreSQL extension 'pgvector' (vector) is required. Install pgvector or run `docker compose up -d`.",
    );
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS _schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  const entries = (await readdir(sqlDir))
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));

  const appliedRows = await pool.query<{ filename: string }>("SELECT filename FROM _schema_migrations");
  const alreadyApplied = new Set(appliedRows.rows.map((r) => r.filename));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const filename of entries) {
    if (alreadyApplied.has(filename)) {
      skipped.push(filename);
      continue;
    }
    const sqlText = await readFile(path.join(sqlDir, filename), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sqlText);
      await client.query(
        "INSERT INTO _schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING",
        [filename],
      );
      await client.query("COMMIT");
      applied.push(filename);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw new Error(`Migration ${filename} failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      client.release();
    }
  }

  return { applied, skipped };
}
