import type { DbQueryable } from "../data-engine/storage/pool.js";

export interface SemanticMemoryRow {
  id: number;
  scope: string;
  companyId: number | null;
  memoryKey: string;
  memoryValue: unknown;
  confidence: number;
  sourceNote: string | null;
  validFrom: string;
  validTo: string | null;
}

export async function loadSemanticMemory(
  db: DbQueryable,
  params: { companyId: number | null; asOfDate: Date },
): Promise<SemanticMemoryRow[]> {
  const res = await db.query<{
    id: string;
    scope: string;
    company_id: string | null;
    memory_key: string;
    memory_value: unknown;
    confidence: string;
    source_note: string | null;
    valid_from: string;
    valid_to: string | null;
  }>(
    `SELECT id, scope, company_id, memory_key, memory_value, confidence::text AS confidence,
            source_note, valid_from::text AS valid_from, valid_to::text AS valid_to
     FROM semantic_memory
     WHERE ($1::bigint IS NULL OR company_id IS NULL OR company_id = $1)
       AND valid_from <= $2::timestamptz
       AND (valid_to IS NULL OR valid_to > $2::timestamptz)
     ORDER BY scope, memory_key, valid_from DESC`,
    [params.companyId, params.asOfDate.toISOString()],
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    scope: r.scope,
    companyId: r.company_id ? Number(r.company_id) : null,
    memoryKey: r.memory_key,
    memoryValue: r.memory_value,
    confidence: Number(r.confidence),
    sourceNote: r.source_note,
    validFrom: new Date(r.valid_from).toISOString(),
    validTo: r.valid_to ? new Date(r.valid_to).toISOString() : null,
  }));
}

export async function loadActiveAliasMap(
  db: DbQueryable,
  asOfDate: Date,
): Promise<Map<number, string[]>> {
  const rows = await db.query<{ company_id: string | null; memory_value: { aliases?: string[] } }>(
    `SELECT company_id, memory_value
     FROM semantic_memory
     WHERE scope = 'company_aliases'
       AND valid_from <= $1::timestamptz
       AND (valid_to IS NULL OR valid_to > $1::timestamptz)`,
    [asOfDate.toISOString()],
  );
  const map = new Map<number, string[]>();
  for (const r of rows.rows) {
    if (!r.company_id) continue;
    const cid = Number(r.company_id);
    const list = Array.isArray(r.memory_value?.aliases) ? r.memory_value.aliases.map(String) : [];
    map.set(cid, [...(map.get(cid) ?? []), ...list]);
  }
  return map;
}

export async function saveSemanticRule(
  db: DbQueryable,
  params: {
    scope: string;
    companyId: number | null;
    memoryKey: string;
    memoryValue: unknown;
    confidence?: number;
    sourceNote?: string;
    validFrom: Date;
    validTo?: Date | null;
  },
): Promise<number> {
  const res = await db.query<{ id: string }>(
    `INSERT INTO semantic_memory (
       scope, company_id, memory_key, memory_value, confidence, source_note, valid_from, valid_to
     )
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7::timestamptz, $8::timestamptz)
     ON CONFLICT (scope, company_id, memory_key, valid_from) DO UPDATE SET
       memory_value = EXCLUDED.memory_value,
       confidence = EXCLUDED.confidence,
       source_note = EXCLUDED.source_note,
       valid_to = EXCLUDED.valid_to,
       updated_at = now()
     RETURNING id`,
    [
      params.scope,
      params.companyId,
      params.memoryKey,
      JSON.stringify(params.memoryValue),
      params.confidence ?? 1.0,
      params.sourceNote ?? null,
      params.validFrom.toISOString(),
      params.validTo ? params.validTo.toISOString() : null,
    ],
  );
  return Number(res.rows[0]!.id);
}
