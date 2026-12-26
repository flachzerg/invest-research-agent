import type { DbQueryable } from "./pool.js";
import type { CompanyRecord } from "../ingestion/types.js";

export interface FinancialTrendRow {
  metricId: number;
  metricName: string;
  periodType: "FY" | "QTD" | "YTD" | "INSTANT";
  fiscalPeriod: string;
  periodStart: string | null;
  periodEnd: string;
  filedDate: string | null;
  acceptedAt: string | null;
  disclosedAt: string;
  value: number;
  unit: string;
  xbrlTag: string | null;
  filingType: string | null;
  accessionNo: string | null;
  isAmended: boolean;
  sourceUrl: string | null;
  qoqPct: number | null;
  yoyPct: number | null;
}

export interface FinancialQueryResult {
  company: { id: number; ticker: string; name: string; isPublic: boolean };
  asOfDate: string;
  dataGap: boolean;
  dataGapReason: string | null;
  metrics: FinancialTrendRow[];
}

export interface EvidenceSearchRow {
  chunkId: number;
  rawItemId: number;
  companyId: number;
  ticker: string;
  sourceId: number;
  sourceName: string;
  sourceType: string;
  publisherGroup: string | null;
  credibilityTier: 1 | 2 | 3 | 4;
  roleLabel: string;
  title: string;
  author: string | null;
  publishedAt: string;
  url: string;
  locationRef: string;
  quoteText: string;
  charStart: number;
  charEnd: number;
  topicTags: string[];
  rank: number;
}

export interface PeopleChangeRow {
  id: number;
  personName: string;
  role: string | null;
  changeType: string;
  eventDate: string | null;
  disclosedAt: string;
  evidenceTier: 1 | 2 | 3 | 4;
  status: string;
  rawItemId: number | null;
  chunkId: number | null;
  summary: string;
  sourceUrl: string | null;
}

export interface SignalEvidenceRef {
  chunkId?: number;
  rawItemId?: number;
  metricId?: number;
  sourceName: string;
  sourceType: string;
  credibilityTier: 1 | 2 | 3 | 4;
  url: string;
  locationRef: string;
  publishedAt: string;
}

export interface SignalRow {
  id: number;
  signalKey: string;
  companyId: number;
  ticker: string;
  signalType: string;
  asOfDate: string;
  detectedAt: string;
  eventWindowStart: string;
  eventWindowEnd: string;
  independentSourceCount: number;
  sourceTypes: string[];
  bestCredibilityTier: 1 | 2 | 3 | 4;
  confidence: number;
  status: string;
  whatHappened: string;
  whyFollowUp: string;
  counterEvidence: string;
  evidenceRefs: SignalEvidenceRef[];
  metadata: Record<string, unknown>;
}

export interface QuoteVerificationResult {
  verified: boolean;
  chunkId: number;
  rawItemId: number | null;
  locationRef: string | null;
  url: string | null;
  publishedAt: string | null;
  sourceName: string | null;
  credibilityTier: number | null;
  matchStartInChunk: number | null;
  matchEndInChunk: number | null;
  reason: string;
}

export async function getCompanyByTicker(
  db: DbQueryable,
  ticker: string,
): Promise<CompanyRecord | null> {
  const res = await db.query<{
    id: string;
    ticker: string;
    name: string;
    aliases: string[];
    is_public: boolean;
    sector_tags: string[];
    cik: string | null;
  }>(
    "SELECT id, ticker, name, aliases, is_public, sector_tags, cik FROM companies WHERE upper(ticker) = upper($1)",
    [ticker.trim()],
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    id: Number(r.id),
    ticker: r.ticker,
    name: r.name,
    aliases: Array.isArray(r.aliases) ? r.aliases.map(String) : [],
    isPublic: r.is_public,
    sectorTags: Array.isArray(r.sector_tags) ? r.sector_tags.map(String) : [],
    cik: r.cik,
  };
}

export async function queryFinancialTrends(
  db: DbQueryable,
  params: {
    ticker: string;
    metrics?: string[];
    periodType?: "FY" | "QTD" | "YTD" | "ALL";
    asOfDate: Date;
    limit?: number;
  },
): Promise<FinancialQueryResult> {
  const company = await getCompanyByTicker(db, params.ticker);
  if (!company) throw new Error(`Unknown company ticker: ${params.ticker}`);

  const metricFilter = params.metrics && params.metrics.length > 0 ? params.metrics : null;
  const periodTypeFilter =
    params.periodType && params.periodType !== "ALL" ? params.periodType : null;
  const limit = Math.min(Math.max(params.limit ?? 40, 1), 200);

  const res = await db.query<{
    id: string;
    metric_name: string;
    period_type: "FY" | "QTD" | "YTD" | "INSTANT";
    fiscal_period: string;
    period_start: string | null;
    period_end: string;
    filed_date: string | null;
    accepted_at: string | null;
    disclosed_at: string;
    value: string;
    unit: string;
    xbrl_tag: string | null;
    filing_type: string | null;
    accession_no: string | null;
    is_amended: boolean;
    source_url: string | null;
    qoq_pct: string | null;
    yoy_pct: string | null;
  }>(
    `WITH dedup AS (
       SELECT
         fm.*,
         ROW_NUMBER() OVER (
           PARTITION BY fm.metric_name, fm.period_type, fm.period_end
           ORDER BY
             CASE
               WHEN fm.accession_no IS NOT NULL
                 AND COALESCE(fm.xbrl_tag, '') NOT LIKE '%yahoo-finance%'
               THEN 0
               ELSE 1
             END ASC,
             fm.disclosed_at DESC, fm.is_amended DESC, fm.accession_no DESC NULLS LAST, fm.id DESC
         ) AS rn
       FROM financial_metrics fm
       WHERE fm.company_id = $1
         AND fm.disclosed_at <= $2::timestamptz
         AND ($3::text[] IS NULL OR fm.metric_name = ANY($3::text[]))
         AND ($4::text IS NULL OR fm.period_type = $4::text)
     ),
     canonical AS (SELECT * FROM dedup WHERE rn = 1),
     with_qoq AS (
       SELECT
         c.*,
         LAG(c.value) OVER (PARTITION BY c.metric_name, c.period_type ORDER BY c.period_end ASC) AS prev_q_value,
         LAG(c.period_end) OVER (PARTITION BY c.metric_name, c.period_type ORDER BY c.period_end ASC) AS prev_q_end
       FROM canonical c
     )
     SELECT
       cur.id, cur.metric_name, cur.period_type, cur.fiscal_period,
       cur.period_start::text AS period_start, cur.period_end::text AS period_end,
       cur.filed_date::text AS filed_date, cur.accepted_at::text AS accepted_at,
       cur.disclosed_at::text AS disclosed_at, cur.value::text AS value, cur.unit,
       cur.xbrl_tag, cur.filing_type, cur.accession_no, cur.is_amended, cur.source_url,
       CASE
         WHEN cur.period_type = 'QTD'
           AND cur.prev_q_value IS NOT NULL AND cur.prev_q_value <> 0
           AND cur.prev_q_end IS NOT NULL
           AND (cur.period_end - cur.prev_q_end) BETWEEN 75 AND 115
         THEN ROUND(((cur.value - cur.prev_q_value) / ABS(cur.prev_q_value)) * 100.0, 2)::text
         ELSE NULL
       END AS qoq_pct,
       CASE
         WHEN cur.period_type IN ('QTD', 'FY')
           AND prev_yr.value IS NOT NULL AND prev_yr.value <> 0
         THEN ROUND(((cur.value - prev_yr.value) / ABS(prev_yr.value)) * 100.0, 2)::text
         ELSE NULL
       END AS yoy_pct
     FROM with_qoq cur
     LEFT JOIN LATERAL (
       SELECT p.value FROM canonical p
       WHERE p.metric_name = cur.metric_name
         AND p.period_type = cur.period_type
         AND (cur.period_end - p.period_end) BETWEEN 345 AND 385
       ORDER BY ABS((cur.period_end - p.period_end) - 365) ASC
       LIMIT 1
     ) prev_yr ON true
     ORDER BY cur.period_end DESC, cur.metric_name ASC
     LIMIT $5`,
    [company.id, params.asOfDate.toISOString(), metricFilter, periodTypeFilter, limit],
  );

  const metrics: FinancialTrendRow[] = res.rows.map((r) => ({
    metricId: Number(r.id),
    metricName: r.metric_name,
    periodType: r.period_type,
    fiscalPeriod: r.fiscal_period,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    filedDate: r.filed_date,
    acceptedAt: r.accepted_at ? new Date(r.accepted_at).toISOString() : null,
    disclosedAt: new Date(r.disclosed_at).toISOString(),
    value: Number(r.value),
    unit: r.unit,
    xbrlTag: r.xbrl_tag,
    filingType: r.filing_type,
    accessionNo: r.accession_no,
    isAmended: r.is_amended,
    sourceUrl: r.source_url,
    qoqPct: r.qoq_pct !== null ? Number(r.qoq_pct) : null,
    yoyPct: r.yoy_pct !== null ? Number(r.yoy_pct) : null,
  }));

  const dataGap = metrics.length === 0;
  const dataGapReason = dataGap
    ? !company.isPublic
      ? `${company.name} (${company.ticker}) 为非上市公司，缺少 SEC 定期财报披露（数据不足/未知）。`
      : `${company.name} (${company.ticker}) 在截止日 ${params.asOfDate.toISOString()} 前暂无结构化财务指标（数据不足/未知）。`
    : null;

  return {
    company: { id: company.id, ticker: company.ticker, name: company.name, isPublic: company.isPublic },
    asOfDate: params.asOfDate.toISOString(),
    dataGap,
    dataGapReason,
    metrics,
  };
}

export async function searchEvidence(
  db: DbQueryable,
  params: {
    ticker: string;
    topic?: string;
    query?: string;
    sourceTypes?: string[];
    since?: Date;
    until?: Date;
    asOfDate: Date;
    limit?: number;
  },
): Promise<EvidenceSearchRow[]> {
  const company = await getCompanyByTicker(db, params.ticker);
  if (!company) throw new Error(`Unknown company ticker: ${params.ticker}`);

  const effectiveUntil =
    params.until && params.until < params.asOfDate ? params.until : params.asOfDate;
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 80);
  const queryText = params.query?.trim() || null;
  const topic = params.topic?.trim().toLowerCase() || null;
  const sourceTypes = params.sourceTypes && params.sourceTypes.length > 0 ? params.sourceTypes : null;

  const res = await db.query<{
    chunk_id: string;
    raw_item_id: string;
    company_id: string;
    ticker: string;
    source_id: string;
    source_name: string;
    source_type: string;
    publisher_group: string | null;
    credibility_tier: number;
    role_label: string;
    title: string;
    author: string | null;
    published_at: string;
    url: string;
    location_ref: string;
    quote_text: string;
    char_start: number;
    char_end: number;
    topic_tags: string[];
    rank: string;
  }>(
    `SELECT
       ec.id AS chunk_id, ec.raw_item_id, ec.company_id, c.ticker,
       s.id AS source_id, s.name AS source_name, s.source_type, s.publisher_group,
       s.credibility_tier, s.role_label,
       r.title, r.author, r.published_at::text AS published_at, r.url,
       ec.location_ref, ec.quote_text, ec.char_start, ec.char_end, ec.topic_tags,
       (
         CASE WHEN $3::text IS NOT NULL
           THEN ts_rank_cd(ec.tsv, websearch_to_tsquery('simple', $3::text))
           ELSE 0.5
         END
         * (CASE s.credibility_tier WHEN 1 THEN 1.0 WHEN 2 THEN 0.85 WHEN 3 THEN 0.70 ELSE 0.45 END)
       )::text AS rank
     FROM evidence_chunks ec
     JOIN companies c ON c.id = ec.company_id
     JOIN raw_items r ON r.id = ec.raw_item_id
     JOIN sources s ON s.id = r.source_id
     WHERE ec.company_id = $1
       AND r.published_at <= $2::timestamptz
       AND ($4::timestamptz IS NULL OR r.published_at >= $4::timestamptz)
       AND ($5::text[] IS NULL OR s.source_type = ANY($5::text[]))
       AND ($6::text IS NULL OR ec.topic_tags ? $6::text)
       AND (
         $3::text IS NULL
         OR ec.tsv @@ websearch_to_tsquery('simple', $3::text)
         OR ec.quote_text ILIKE '%' || $3::text || '%'
         OR r.title ILIKE '%' || $3::text || '%'
       )
     ORDER BY
       (
         CASE WHEN $3::text IS NOT NULL
           THEN ts_rank_cd(ec.tsv, websearch_to_tsquery('simple', $3::text))
           ELSE 0.5
         END
         * (CASE s.credibility_tier WHEN 1 THEN 1.0 WHEN 2 THEN 0.85 WHEN 3 THEN 0.70 ELSE 0.45 END)
       ) DESC,
       r.published_at DESC,
       ec.id DESC
     LIMIT $7`,
    [
      company.id,
      effectiveUntil.toISOString(),
      queryText,
      params.since ? params.since.toISOString() : null,
      sourceTypes,
      topic,
      limit,
    ],
  );

  return res.rows.map((r) => ({
    chunkId: Number(r.chunk_id),
    rawItemId: Number(r.raw_item_id),
    companyId: Number(r.company_id),
    ticker: r.ticker,
    sourceId: Number(r.source_id),
    sourceName: r.source_name,
    sourceType: r.source_type,
    publisherGroup: r.publisher_group,
    credibilityTier: r.credibility_tier as 1 | 2 | 3 | 4,
    roleLabel: r.role_label,
    title: r.title,
    author: r.author,
    publishedAt: new Date(r.published_at).toISOString(),
    url: r.url,
    locationRef: r.location_ref,
    quoteText: r.quote_text,
    charStart: r.char_start,
    charEnd: r.char_end,
    topicTags: Array.isArray(r.topic_tags) ? r.topic_tags.map(String) : [],
    rank: Number(r.rank),
  }));
}

export async function getPeopleChanges(
  db: DbQueryable,
  params: { ticker: string; since?: Date; until?: Date; asOfDate: Date; limit?: number },
): Promise<PeopleChangeRow[]> {
  const company = await getCompanyByTicker(db, params.ticker);
  if (!company) throw new Error(`Unknown company ticker: ${params.ticker}`);
  const effectiveUntil =
    params.until && params.until < params.asOfDate ? params.until : params.asOfDate;
  const limit = Math.min(Math.max(params.limit ?? 30, 1), 100);

  const res = await db.query<{
    id: string;
    person_name: string;
    role: string | null;
    change_type: string;
    event_date: string | null;
    disclosed_at: string;
    evidence_tier: number;
    status: string;
    raw_item_id: string | null;
    chunk_id: string | null;
    summary: string;
    source_url: string | null;
  }>(
    `SELECT pt.id, pt.person_name, pt.role, pt.change_type, pt.event_date::text AS event_date,
            pt.disclosed_at::text AS disclosed_at, pt.evidence_tier, pt.status,
            pt.raw_item_id, pt.chunk_id, pt.summary, pt.source_url
     FROM people_timeline pt
     LEFT JOIN raw_items r ON r.id = pt.raw_item_id
     WHERE pt.company_id = $1
       AND pt.disclosed_at <= $2::timestamptz
       AND (r.id IS NULL OR r.published_at <= $2::timestamptz)
       AND ($3::timestamptz IS NULL OR pt.disclosed_at >= $3::timestamptz)
     ORDER BY pt.disclosed_at DESC, pt.evidence_tier ASC, pt.id DESC
     LIMIT $4`,
    [company.id, effectiveUntil.toISOString(), params.since ? params.since.toISOString() : null, limit],
  );

  return res.rows.map((r) => ({
    id: Number(r.id),
    personName: r.person_name,
    role: r.role,
    changeType: r.change_type,
    eventDate: r.event_date,
    disclosedAt: new Date(r.disclosed_at).toISOString(),
    evidenceTier: r.evidence_tier as 1 | 2 | 3 | 4,
    status: r.status,
    rawItemId: r.raw_item_id ? Number(r.raw_item_id) : null,
    chunkId: r.chunk_id ? Number(r.chunk_id) : null,
    summary: r.summary,
    sourceUrl: r.source_url,
  }));
}

export async function getSignals(
  db: DbQueryable,
  params: { ticker: string; since?: Date; asOfDate: Date; minConfidence?: number; limit?: number },
): Promise<SignalRow[]> {
  const company = await getCompanyByTicker(db, params.ticker);
  if (!company) throw new Error(`Unknown company ticker: ${params.ticker}`);
  const minConf = params.minConfidence ?? 0;
  const limit = Math.min(Math.max(params.limit ?? 30, 1), 100);

  const res = await db.query<{
    id: string;
    signal_key: string;
    company_id: string;
    ticker: string;
    signal_type: string;
    as_of_date: string;
    detected_at: string;
    event_window_start: string;
    event_window_end: string;
    independent_source_count: number;
    source_types: string[];
    best_credibility_tier: number;
    confidence: string;
    status: string;
    what_happened: string;
    why_follow_up: string;
    counter_evidence: string;
    evidence_refs: SignalEvidenceRef[];
    metadata: Record<string, unknown>;
  }>(
    `SELECT
       s.id, s.signal_key, s.company_id, c.ticker, s.signal_type,
       s.as_of_date::text AS as_of_date, s.detected_at::text AS detected_at,
       s.event_window_start::text AS event_window_start, s.event_window_end::text AS event_window_end,
       s.independent_source_count, s.source_types, s.best_credibility_tier,
       s.confidence::text AS confidence, s.status,
       s.what_happened, s.why_follow_up, s.counter_evidence, s.evidence_refs, s.metadata
     FROM signals s
     JOIN companies c ON c.id = s.company_id
     WHERE s.company_id = $1
       AND s.as_of_date <= $2::timestamptz
       AND s.event_window_end <= $2::timestamptz
       AND ($3::timestamptz IS NULL OR s.event_window_end >= $3::timestamptz)
       AND s.confidence >= $4
     ORDER BY s.as_of_date DESC, s.confidence DESC, s.id DESC
     LIMIT $5`,
    [company.id, params.asOfDate.toISOString(), params.since ? params.since.toISOString() : null, minConf, limit],
  );

  const cutoffMs = params.asOfDate.getTime();
  const rawItemIds = new Set<number>();
  for (const row of res.rows) {
    for (const ref of row.evidence_refs ?? []) {
      if (typeof ref.rawItemId === "number") rawItemIds.add(ref.rawItemId);
    }
  }

  const validRawItems = new Set<number>();
  if (rawItemIds.size > 0) {
    const checkRes = await db.query<{ id: string }>(
      "SELECT id FROM raw_items WHERE id = ANY($1::bigint[]) AND published_at <= $2::timestamptz",
      [Array.from(rawItemIds), params.asOfDate.toISOString()],
    );
    for (const r of checkRes.rows) validRawItems.add(Number(r.id));
  }

  const out: SignalRow[] = [];
  for (const r of res.rows) {
    const refs = Array.isArray(r.evidence_refs) ? r.evidence_refs : [];
    const safeRefs = refs.filter((ref) => {
      const pubMs = Date.parse(ref.publishedAt);
      if (!Number.isFinite(pubMs) || pubMs > cutoffMs) return false;
      if (typeof ref.rawItemId === "number" && !validRawItems.has(ref.rawItemId)) return false;
      return true;
    });
    if (refs.length > 0 && safeRefs.length === 0) continue;

    out.push({
      id: Number(r.id),
      signalKey: r.signal_key,
      companyId: Number(r.company_id),
      ticker: r.ticker,
      signalType: r.signal_type,
      asOfDate: new Date(r.as_of_date).toISOString(),
      detectedAt: new Date(r.detected_at).toISOString(),
      eventWindowStart: new Date(r.event_window_start).toISOString(),
      eventWindowEnd: new Date(r.event_window_end).toISOString(),
      independentSourceCount: r.independent_source_count,
      sourceTypes: Array.isArray(r.source_types) ? r.source_types.map(String) : [],
      bestCredibilityTier: r.best_credibility_tier as 1 | 2 | 3 | 4,
      confidence: Number(r.confidence),
      status: r.status,
      whatHappened: r.what_happened,
      whyFollowUp: r.why_follow_up,
      counterEvidence: r.counter_evidence,
      evidenceRefs: safeRefs,
      metadata: r.metadata ?? {},
    });
  }
  return out;
}

export function normalizeUnicodeWhitespace(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

export async function verifyQuoteInChunk(
  db: DbQueryable,
  params: { chunkId: number; quoteText: string; asOfDate: Date },
): Promise<QuoteVerificationResult> {
  const res = await db.query<{
    chunk_id: string;
    raw_item_id: string;
    location_ref: string;
    quote_text: string;
    char_start: number;
    char_end: number;
    body_text: string;
    url: string;
    published_at: string;
    source_name: string;
    credibility_tier: number;
  }>(
    `SELECT ec.id AS chunk_id, ec.raw_item_id, ec.location_ref, ec.quote_text,
            ec.char_start, ec.char_end, r.body_text, r.url, r.published_at::text AS published_at,
            s.name AS source_name, s.credibility_tier
     FROM evidence_chunks ec
     JOIN raw_items r ON r.id = ec.raw_item_id
     JOIN sources s ON s.id = r.source_id
     WHERE ec.id = $1 AND r.published_at <= $2::timestamptz`,
    [params.chunkId, params.asOfDate.toISOString()],
  );

  const row = res.rows[0];
  if (!row) {
    return {
      verified: false,
      chunkId: params.chunkId,
      rawItemId: null,
      locationRef: null,
      url: null,
      publishedAt: null,
      sourceName: null,
      credibilityTier: null,
      matchStartInChunk: null,
      matchEndInChunk: null,
      reason: "Chunk not found or published after as_of_date cutoff",
    };
  }

  const sliced = row.body_text.slice(row.char_start, row.char_end);
  if (sliced !== row.quote_text) {
    return {
      verified: false,
      chunkId: Number(row.chunk_id),
      rawItemId: Number(row.raw_item_id),
      locationRef: row.location_ref,
      url: row.url,
      publishedAt: new Date(row.published_at).toISOString(),
      sourceName: row.source_name,
      credibilityTier: row.credibility_tier,
      matchStartInChunk: null,
      matchEndInChunk: null,
      reason: "Chunk offset invariant mismatch against raw_items.body_text",
    };
  }

  const normalizedQuote = normalizeUnicodeWhitespace(params.quoteText);
  const normalizedChunk = normalizeUnicodeWhitespace(sliced);
  if (!normalizedQuote) {
    return {
      verified: false,
      chunkId: Number(row.chunk_id),
      rawItemId: Number(row.raw_item_id),
      locationRef: row.location_ref,
      url: row.url,
      publishedAt: new Date(row.published_at).toISOString(),
      sourceName: row.source_name,
      credibilityTier: row.credibility_tier,
      matchStartInChunk: null,
      matchEndInChunk: null,
      reason: "Empty quote text",
    };
  }

  const matchIdx = normalizedChunk.indexOf(normalizedQuote);
  if (matchIdx === -1) {
    return {
      verified: false,
      chunkId: Number(row.chunk_id),
      rawItemId: Number(row.raw_item_id),
      locationRef: row.location_ref,
      url: row.url,
      publishedAt: new Date(row.published_at).toISOString(),
      sourceName: row.source_name,
      credibilityTier: row.credibility_tier,
      matchStartInChunk: null,
      matchEndInChunk: null,
      reason: "Quote does not appear verbatim within cited chunk [char_start, char_end)",
    };
  }

  return {
    verified: true,
    chunkId: Number(row.chunk_id),
    rawItemId: Number(row.raw_item_id),
    locationRef: row.location_ref,
    url: row.url,
    publishedAt: new Date(row.published_at).toISOString(),
    sourceName: row.source_name,
    credibilityTier: row.credibility_tier,
    matchStartInChunk: matchIdx,
    matchEndInChunk: matchIdx + normalizedQuote.length,
    reason: "Exact verbatim match within cited chunk",
  };
}
