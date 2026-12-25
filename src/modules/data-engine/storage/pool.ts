import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import { loadConfig } from "../../../config.js";

export type DbQueryable = Pick<Pool, "query"> | Pick<PoolClient, "query">;

export function createPool(databaseUrl?: string): Pool {
  const url = databaseUrl ?? loadConfig().databaseUrl;
  return new Pool({
    connectionString: url,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function queryRows<T extends QueryResultRow>(
  db: DbQueryable,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const res: QueryResult<T> = await db.query<T>(sql, params);
  return res.rows;
}
