import type { DbQueryable } from "../data-engine/storage/pool.js";

export interface EpisodicMemoryRow {
  id: number;
  companyId: number;
  reportId: number | null;
  asOfDate: string;
  memoryType: string;
  keyHypotheses: string[];
  watchedSignals: string[];
  thesisSummary: string;
  createdAt: string;
}

export async function loadEpisodicMemory(
  db: DbQueryable,
  params: { companyId: number; asOfDate: Date; limit?: number },
): Promise<EpisodicMemoryRow[]> {
  const res = await db.query<{
    id: string;
    company_id: string;
    report_id: string | null;
    as_of_date: string;
    memory_type: string;
    key_hypotheses: string[];
    watched_signals: string[];
    thesis_summary: string;
    created_at: string;
  }>(
    `SELECT id, company_id, report_id, as_of_date::text AS as_of_date, memory_type,
            key_hypotheses, watched_signals, thesis_summary, created_at::text AS created_at
     FROM episodic_memory
     WHERE company_id = $1 AND as_of_date < $2::timestamptz
     ORDER BY as_of_date DESC, id DESC
     LIMIT $3`,
    [params.companyId, params.asOfDate.toISOString(), params.limit ?? 5],
  );

  return res.rows.map((r) => ({
    id: Number(r.id),
    companyId: Number(r.company_id),
    reportId: r.report_id ? Number(r.report_id) : null,
    asOfDate: new Date(r.as_of_date).toISOString(),
    memoryType: r.memory_type,
    keyHypotheses: Array.isArray(r.key_hypotheses) ? r.key_hypotheses.map(String) : [],
    watchedSignals: Array.isArray(r.watched_signals) ? r.watched_signals.map(String) : [],
    thesisSummary: r.thesis_summary,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

export async function saveEpisodicSnapshot(
  db: DbQueryable,
  params: {
    companyId: number;
    reportId: number | null;
    asOfDate: Date;
    thesisSummary: string;
    keyHypotheses: string[];
    watchedSignals: string[];
  },
): Promise<number> {
  const res = await db.query<{ id: string }>(
    `INSERT INTO episodic_memory (
       company_id, report_id, as_of_date, memory_type,
       key_hypotheses, watched_signals, thesis_summary
     )
     VALUES ($1, $2, $3::timestamptz, 'report_snapshot', $4::jsonb, $5::jsonb, $6)
     RETURNING id`,
    [
      params.companyId,
      params.reportId,
      params.asOfDate.toISOString(),
      JSON.stringify(params.keyHypotheses),
      JSON.stringify(params.watchedSignals),
      params.thesisSummary,
    ],
  );
  return Number(res.rows[0]!.id);
}

export function extractStructuredEpisodicSummary(markdown: string): {
  thesisSummary: string;
  keyHypotheses: string[];
} {
  const sec1Match = /##\s*1\.[^\n]*\n([\s\S]*?)(?=\n##\s*2\.|$)/.exec(markdown);
  const block = sec1Match?.[1] ?? markdown;
  const paragraphs = block
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 12 && !l.startsWith("#") && !l.startsWith("---"));

  const thesisSummary = (paragraphs[0] ?? "已完成本期基本面研究。").slice(0, 420);
  const keyHypotheses = markdown
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => (l.startsWith("- ") || l.includes("[系统推断]")) && l.length > 16)
    .slice(0, 5)
    .map((l) => l.replace(/^[-*]\s+/, "").slice(0, 220));

  return { thesisSummary, keyHypotheses };
}
