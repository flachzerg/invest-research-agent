import type { Pool } from "pg";
import { loadSemanticMemory } from "../../memory/semantic.js";
import { getCompanyByTicker, type SignalEvidenceRef, type SignalRow } from "../storage/queries.js";

export interface SignalDetectionOptions {
  ticker: string;
  asOfDate: Date;
  spikeRatioThreshold?: number;
  spikeMinCount7d?: number;
  sentimentDeltaThreshold?: number;
  toneDeltaThreshold?: number;
}

const POSITIVE_SENTIMENT_TERMS = new Set([
  "beat", "beats", "breakthrough", "accelerate", "accelerating", "acceleration", "strong",
  "record", "surge", "surged", "outperform", "upgrade", "bullish", "leading",
  "milestone", "profit", "profitable", "expansion", "momentum", "innovation",
  "adoption", "launch", "launched", "partnership", "win", "wins", "efficiency", "improved",
]);

const NEGATIVE_SENTIMENT_TERMS = new Set([
  "miss", "missed", "delay", "delayed", "lawsuit", "antitrust", "probe", "investigation",
  "ban", "export", "restriction", "restrictions", "decline", "declining", "drop", "dropped",
  "weak", "weakness", "layoff", "layoffs", "cut", "cuts", "shortage", "bottleneck", "concern",
  "concerns", "risk", "risks", "warning", "downgrade", "bearish", "slump", "bug", "vulnerability",
  "outage", "fine", "penalty", "slowdown", "headwind", "headwinds", "loss", "losses", "friction",
]);

const NEGATION_WORDS = new Set(["not", "no", "never", "without", "hardly", "barely", "less"]);

const CONFIDENT_TONE_TERMS = new Set([
  "confident", "accelerate", "accelerating", "unprecedented", "robust", "strong", "expanding",
  "expansion", "record", "milestone", "scale", "scaling", "leading", "breakthrough", "commit",
  "committed", "invest", "investing", "opportunity", "outperform", "momentum",
]);

const CAUTIOUS_TONE_TERMS = new Set([
  "cautious", "uncertain", "uncertainty", "headwind", "headwinds", "constraint", "constraints",
  "bottleneck", "pressure", "moderation", "moderating", "slowdown", "challenging", "regulatory",
  "compliance", "restriction", "restrictions", "risk", "risks", "volatile", "volatility",
  "transition", "conservative", "macroeconomic", "cost", "litigation",
]);

function tokenizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Deterministic negation-aware lexicon polarity score in [-1, 1].
 */
export function computeLexiconSentimentScore(text: string): number {
  const words = tokenizeWords(text);
  let pos = 0;
  let neg = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const prevNegated = i > 0 && NEGATION_WORDS.has(words[i - 1]!);
    if (POSITIVE_SENTIMENT_TERMS.has(w)) {
      if (prevNegated) neg += 1;
      else pos += 1;
    } else if (NEGATIVE_SENTIMENT_TERMS.has(w)) {
      if (prevNegated) pos += 0.5;
      else neg += 1;
    }
  }
  const total = pos + neg;
  if (total === 0) return 0;
  return Number(((pos - neg) / total).toFixed(4));
}

/**
 * Deterministic official/executive tone score in [-1, 1] (+1 confident/expansionary, -1 cautious/constrained).
 */
export function computeManagementToneScore(text: string): number {
  const words = tokenizeWords(text);
  let confident = 0;
  let cautious = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const prevNegated = i > 0 && NEGATION_WORDS.has(words[i - 1]!);
    if (CONFIDENT_TONE_TERMS.has(w)) {
      if (prevNegated) cautious += 1;
      else confident += 1;
    } else if (CAUTIOUS_TONE_TERMS.has(w)) {
      if (prevNegated) confident += 0.5;
      else cautious += 1;
    }
  }
  const total = confident + cautious;
  if (total === 0) return 0;
  return Number(((confident - cautious) / total).toFixed(4));
}

export function computeSignalConfidence(
  bestCredibilityTier: 1 | 2 | 3 | 4,
  distinctSourceTypesCount: number,
  tier4MaxConfidence = 0.45,
): number {
  const baseByTier: Record<1 | 2 | 3 | 4, number> = { 1: 0.85, 2: 0.65, 3: 0.55, 4: 0.35 };
  const clampedTier4Cap = Math.min(0.45, Math.max(0, Number.isFinite(tier4MaxConfidence) ? tier4MaxConfidence : 0.45));
  const raw = Math.min(0.95, baseByTier[bestCredibilityTier] + Math.max(0, distinctSourceTypesCount - 1) * 0.1);
  return Number((bestCredibilityTier === 4 ? Math.min(raw, clampedTier4Cap) : raw).toFixed(3));
}

const SCORING_CHAR_LIMIT = 8000;

interface ArticleScoringWindow {
  text: string;
  scoredBodyEndOffset: number;
}

function buildArticleScoringWindow(title: string, bodyText: string): ArticleScoringWindow {
  const cleanTitle = title.trim();
  const bodyLeadTrim = bodyText.length - bodyText.trimStart().length;
  const trimmedBody = bodyText.slice(bodyLeadTrim);
  if (!trimmedBody) {
    return { text: cleanTitle.slice(0, SCORING_CHAR_LIMIT), scoredBodyEndOffset: 0 };
  }
  // Avoid double-counting title when body_text begins with the exact title (e.g. YouTube & arXiv adapters)
  if (!cleanTitle || trimmedBody.toLowerCase().startsWith(cleanTitle.toLowerCase())) {
    const scoredBodyEndOffset = Math.min(bodyText.length, bodyLeadTrim + SCORING_CHAR_LIMIT);
    return {
      text: bodyText.slice(bodyLeadTrim, scoredBodyEndOffset),
      scoredBodyEndOffset,
    };
  }
  const prefix = `${cleanTitle}\n`;
  if (prefix.length >= SCORING_CHAR_LIMIT) {
    return {
      text: prefix.slice(0, SCORING_CHAR_LIMIT),
      scoredBodyEndOffset: bodyLeadTrim,
    };
  }
  const bodyBudget = SCORING_CHAR_LIMIT - prefix.length;
  const scoredBodyEndOffset = Math.min(bodyText.length, bodyLeadTrim + bodyBudget);
  return {
    text: `${prefix}${bodyText.slice(bodyLeadTrim, scoredBodyEndOffset)}`,
    scoredBodyEndOffset,
  };
}

async function selectBestContributingChunks(
  pool: Pool,
  companyId: number,
  rawItemIds: number[],
  scoredBodyEndByRaw: Map<number, number>,
  scorer: (text: string) => number,
  shiftSign: 1 | -1,
): Promise<Map<number, { chunkId: number; locationRef: string }>> {
  const result = new Map<number, { chunkId: number; locationRef: string }>();
  if (rawItemIds.length === 0) return result;
  const rows = await pool.query<{
    raw_item_id: string;
    chunk_id: string;
    location_ref: string;
    char_start: number;
    char_end: number;
    quote_text: string;
  }>(
    `SELECT ec.raw_item_id, ec.id AS chunk_id, ec.location_ref, ec.char_start, ec.char_end, ec.quote_text
     FROM evidence_chunks ec
     WHERE ec.company_id = $1
       AND ec.raw_item_id = ANY($2::bigint[])
     ORDER BY ec.raw_item_id ASC, ec.id ASC`,
    [companyId, rawItemIds],
  );

  // Score strictly the exact substring of each chunk that overlaps [0, scoredBodyEndOffset)
  // so straddling chunks or text after a long prepended title can never win using unscored tail text.
  const bestRankByRaw = new Map<number, number>();
  for (const r of rows.rows) {
    const rid = Number(r.raw_item_id);
    const limitEnd = scoredBodyEndByRaw.get(rid) ?? SCORING_CHAR_LIMIT;
    if (r.char_start >= limitEnd) continue;
    const overlapEnd = Math.min(r.char_end, limitEnd);
    const overlapLen = Math.max(0, overlapEnd - r.char_start);
    if (overlapLen === 0) continue;
    const overlapText = r.quote_text.slice(0, overlapLen);
    const directional = scorer(overlapText) * shiftSign;
    const prev = bestRankByRaw.get(rid);
    if (prev === undefined || directional > prev) {
      bestRankByRaw.set(rid, directional);
      result.set(rid, { chunkId: Number(r.chunk_id), locationRef: r.location_ref });
    }
  }
  return result;
}

function filterRefsBeforeCutoff(refs: SignalEvidenceRef[], asOfDate: Date): SignalEvidenceRef[] {
  const cutoffMs = asOfDate.getTime();
  return refs.filter((ref) => {
    const t = Date.parse(ref.publishedAt);
    return Number.isFinite(t) && t <= cutoffMs;
  });
}

export async function upsertSignal(
  pool: Pool,
  payload: {
    signalKey: string;
    companyId: number;
    ticker: string;
    signalType: string;
    asOfDate: Date;
    eventWindowStart: Date;
    eventWindowEnd: Date;
    independentSourceCount: number;
    sourceTypes: string[];
    bestCredibilityTier: 1 | 2 | 3 | 4;
    confidence: number;
    whatHappened: string;
    whyFollowUp: string;
    counterEvidence: string;
    evidenceRefs: SignalEvidenceRef[];
    metadata: Record<string, unknown>;
  },
): Promise<SignalRow> {
  const safeRefs = filterRefsBeforeCutoff(payload.evidenceRefs, payload.asOfDate);
  if (safeRefs.length === 0) {
    throw new Error(`Signal ${payload.signalKey} requires at least one pre-cutoff evidence ref`);
  }

  const res = await pool.query<{ id: string; detected_at: string; status: string }>(
    `INSERT INTO signals (
       signal_key, company_id, signal_type, as_of_date, detected_at,
       event_window_start, event_window_end, independent_source_count,
       source_types, best_credibility_tier, confidence, status,
       what_happened, why_follow_up, counter_evidence, evidence_refs, metadata
     )
     VALUES ($1, $2, $3, $4::timestamptz, now(), $5::timestamptz, $6::timestamptz, $7,
             $8::jsonb, $9, $10, 'active', $11, $12, $13, $14::jsonb, $15::jsonb)
     ON CONFLICT (signal_key) DO UPDATE SET
       detected_at = now(),
       event_window_start = EXCLUDED.event_window_start,
       event_window_end = EXCLUDED.event_window_end,
       independent_source_count = EXCLUDED.independent_source_count,
       source_types = EXCLUDED.source_types,
       best_credibility_tier = EXCLUDED.best_credibility_tier,
       confidence = EXCLUDED.confidence,
       what_happened = EXCLUDED.what_happened,
       why_follow_up = EXCLUDED.why_follow_up,
       counter_evidence = EXCLUDED.counter_evidence,
       evidence_refs = EXCLUDED.evidence_refs,
       metadata = EXCLUDED.metadata
     RETURNING id, detected_at::text AS detected_at, status`,
    [
      payload.signalKey,
      payload.companyId,
      payload.signalType,
      payload.asOfDate.toISOString(),
      payload.eventWindowStart.toISOString(),
      payload.eventWindowEnd.toISOString(),
      payload.independentSourceCount,
      JSON.stringify(payload.sourceTypes),
      payload.bestCredibilityTier,
      payload.confidence,
      payload.whatHappened,
      payload.whyFollowUp,
      payload.counterEvidence,
      JSON.stringify(safeRefs),
      JSON.stringify(payload.metadata),
    ],
  );

  const row = res.rows[0]!;
  return {
    id: Number(row.id),
    signalKey: payload.signalKey,
    companyId: payload.companyId,
    ticker: payload.ticker,
    signalType: payload.signalType,
    asOfDate: payload.asOfDate.toISOString(),
    detectedAt: new Date(row.detected_at).toISOString(),
    eventWindowStart: payload.eventWindowStart.toISOString(),
    eventWindowEnd: payload.eventWindowEnd.toISOString(),
    independentSourceCount: payload.independentSourceCount,
    sourceTypes: payload.sourceTypes,
    bestCredibilityTier: payload.bestCredibilityTier,
    confidence: payload.confidence,
    status: row.status,
    whatHappened: payload.whatHappened,
    whyFollowUp: payload.whyFollowUp,
    counterEvidence: payload.counterEvidence,
    evidenceRefs: safeRefs,
    metadata: payload.metadata,
  };
}

export async function detectSignals(pool: Pool, options: SignalDetectionOptions): Promise<SignalRow[]> {
  const company = await getCompanyByTicker(pool, options.ticker);
  if (!company) throw new Error(`Unknown company ticker: ${options.ticker}`);

  const asOfIso = options.asOfDate.toISOString();
  const ratioThreshold = options.spikeRatioThreshold ?? 2.0;
  const minCount7d = options.spikeMinCount7d ?? 3;
  const sentimentDeltaThreshold = options.sentimentDeltaThreshold ?? 0.22;
  const toneDeltaThreshold = options.toneDeltaThreshold ?? 0.2;

  // Consult valid-time Semantic Memory filter rules so Memory System governs Signal Engine thresholds
  const semanticRules = await loadSemanticMemory(pool, {
    companyId: company.id,
    asOfDate: options.asOfDate,
  });
  const rumorPolicy = semanticRules.find(
    (r) => r.scope === "filter_rules" && r.memoryKey === "community_rumor_policy",
  );
  const rawCap =
    rumorPolicy &&
    typeof rumorPolicy.memoryValue === "object" &&
    rumorPolicy.memoryValue !== null &&
    typeof (rumorPolicy.memoryValue as Record<string, unknown>).tier4_max_confidence === "number"
      ? Number((rumorPolicy.memoryValue as Record<string, unknown>).tier4_max_confidence)
      : 0.45;
  const tier4MaxConfidence = Math.min(0.45, Math.max(0, Number.isFinite(rawCap) ? rawCap : 0.45));

  const emitted: SignalRow[] = [];

  // 1. attention_spike (7d vs 30d weekly baseline)
  const spikeStats = await pool.query<{ count_7d: string; count_prev_30d: string }>(
    `SELECT
       COUNT(DISTINCT COALESCE(r.event_cluster_id, r.content_hash)) FILTER (
         WHERE r.published_at > ($2::timestamptz - INTERVAL '7 days') AND r.published_at <= $2::timestamptz
       )::text AS count_7d,
       COUNT(DISTINCT COALESCE(r.event_cluster_id, r.content_hash)) FILTER (
         WHERE r.published_at > ($2::timestamptz - INTERVAL '37 days') AND r.published_at <= ($2::timestamptz - INTERVAL '7 days')
       )::text AS count_prev_30d
     FROM evidence_chunks ec
     JOIN raw_items r ON r.id = ec.raw_item_id
     WHERE ec.company_id = $1 AND r.published_at <= $2::timestamptz AND r.published_at > ($2::timestamptz - INTERVAL '37 days')`,
    [company.id, asOfIso],
  );

  const count7d = Number(spikeStats.rows[0]?.count_7d ?? 0);
  const countPrev30d = Number(spikeStats.rows[0]?.count_prev_30d ?? 0);
  const baselineWeekly = countPrev30d > 0 ? Number(((countPrev30d / 30) * 7).toFixed(2)) : 0;
  const ratio = baselineWeekly > 0 ? Number((count7d / baselineWeekly).toFixed(2)) : null;

  if (count7d >= minCount7d && (baselineWeekly > 0 ? (ratio ?? 0) >= ratioThreshold : count7d >= 5)) {
    const evRes = await pool.query<{
      chunk_id: string;
      raw_item_id: string;
      source_id: string;
      source_name: string;
      source_type: string;
      publisher_group: string | null;
      credibility_tier: number;
      url: string;
      location_ref: string;
      published_at: string;
    }>(
      `SELECT * FROM (
         SELECT DISTINCT ON (r.id)
           ec.id AS chunk_id, r.id AS raw_item_id, s.id AS source_id, s.name AS source_name,
           s.source_type, s.publisher_group, s.credibility_tier, r.url, ec.location_ref,
           r.published_at::text AS published_at, r.published_at AS pub_ts
         FROM evidence_chunks ec
         JOIN raw_items r ON r.id = ec.raw_item_id
         JOIN sources s ON s.id = r.source_id
         WHERE ec.company_id = $1 AND r.published_at > ($2::timestamptz - INTERVAL '7 days') AND r.published_at <= $2::timestamptz
         ORDER BY r.id, s.credibility_tier ASC, ec.id ASC
       ) sub
       ORDER BY credibility_tier ASC, pub_ts DESC
       LIMIT 10`,
      [company.id, asOfIso],
    );

    if (evRes.rows.length > 0) {
      const bestTier = Math.min(...evRes.rows.map((r) => r.credibility_tier)) as 1 | 2 | 3 | 4;
      const sourceTypes = Array.from(new Set(evRes.rows.map((r) => r.source_type)));
      const indep = new Set(evRes.rows.map((r) => `${r.source_type}:${r.publisher_group ?? r.source_id}`));
      emitted.push(
        await upsertSignal(pool, {
          signalKey: `${company.ticker}:attention_spike:${asOfIso}:7d-vs-30d`,
          companyId: company.id,
          ticker: company.ticker,
          signalType: "attention_spike",
          asOfDate: options.asOfDate,
          eventWindowStart: new Date(options.asOfDate.getTime() - 7 * 24 * 3600 * 1000),
          eventWindowEnd: options.asOfDate,
          independentSourceCount: indep.size,
          sourceTypes,
          bestCredibilityTier: bestTier,
          confidence: computeSignalConfidence(bestTier, sourceTypes.length, tier4MaxConfidence),
          whatHappened: `${company.ticker} 过去 7 天独立事件数达 ${count7d} 条，较前 30 天周均基线（${baselineWeekly} 条/周）显著上升${ratio !== null ? `（${ratio}x）` : ""}。`,
          whyFollowUp: "关注度异常放大常对应产品发布、供应链变化、监管或治理催化，需跟进其对基本面预期的影响。",
          counterEvidence:
            bestTier === 4
              ? "当前样本全部来自 Tier 4 社区来源，置信度上限 0.45，需结合官方披露或主流媒体二次验证。"
              : "需核查是否由单一周期性发布日历集中触发，区分短期噪音与持续趋势。",
          evidenceRefs: evRes.rows.map((r) => ({
            chunkId: Number(r.chunk_id),
            rawItemId: Number(r.raw_item_id),
            sourceName: r.source_name,
            sourceType: r.source_type,
            credibilityTier: r.credibility_tier as 1 | 2 | 3 | 4,
            url: r.url,
            locationRef: r.location_ref,
            publishedAt: new Date(r.published_at).toISOString(),
          })),
          metadata: { count7d, countPrev30d, baselineWeekly, ratio },
        }),
      );
    }
  }

  // 2. people_org_change (Tier 1 standalone SEC 8-K 5.02 + corroboration / non-SEC mentions)
  const officialPeople = await pool.query<{
    id: string;
    disclosed_at: string;
    raw_published_at: string | null;
    evidence_tier: number;
    raw_item_id: string | null;
    chunk_id: string | null;
    source_url: string | null;
    location_ref: string | null;
    source_id: string | null;
    source_name: string | null;
    source_type: string | null;
    publisher_group: string | null;
  }>(
    `SELECT pt.id, pt.disclosed_at::text AS disclosed_at, r.published_at::text AS raw_published_at,
            pt.evidence_tier, pt.raw_item_id, pt.chunk_id,
            pt.source_url, ec.location_ref, s.id AS source_id, s.name AS source_name, s.source_type, s.publisher_group
     FROM people_timeline pt
     LEFT JOIN evidence_chunks ec ON ec.id = pt.chunk_id
     LEFT JOIN raw_items r ON r.id = pt.raw_item_id
     LEFT JOIN sources s ON s.id = r.source_id
     WHERE pt.company_id = $1
       AND pt.disclosed_at <= $2::timestamptz
       AND pt.disclosed_at > ($2::timestamptz - INTERVAL '180 days')
       AND (r.id IS NULL OR r.published_at <= $2::timestamptz)
     ORDER BY pt.disclosed_at DESC, pt.evidence_tier ASC, pt.id DESC
     LIMIT 10`,
    [company.id, asOfIso],
  );

  const secondaryPeople = await pool.query<{
    chunk_id: string;
    raw_item_id: string;
    source_id: string;
    source_name: string;
    source_type: string;
    publisher_group: string | null;
    credibility_tier: number;
    url: string;
    location_ref: string;
    published_at: string;
  }>(
    `SELECT * FROM (
       SELECT DISTINCT ON (r.id)
         ec.id AS chunk_id, r.id AS raw_item_id, s.id AS source_id, s.name AS source_name,
         s.source_type, s.publisher_group, s.credibility_tier, r.url, ec.location_ref,
         r.published_at::text AS published_at, r.published_at AS pub_ts
       FROM evidence_chunks ec
       JOIN raw_items r ON r.id = ec.raw_item_id
       JOIN sources s ON s.id = r.source_id
       WHERE ec.company_id = $1 AND s.source_type <> 'sec_edgar'
         AND r.published_at <= $2::timestamptz AND r.published_at > ($2::timestamptz - INTERVAL '30 days')
         AND (ec.topic_tags ? 'talent_flow' OR ec.quote_text ~* '\\m(resign|resigned|depart|departure|joined|hired|layoff|reorg|appointed|chief|executive|researcher)\\M')
       ORDER BY r.id, s.credibility_tier ASC, ec.id ASC
     ) sub
     ORDER BY credibility_tier ASC, pub_ts DESC
     LIMIT 8`,
    [company.id, asOfIso],
  );

  if (officialPeople.rows.length > 0) {
    const refs: SignalEvidenceRef[] = [];
    const indep = new Set<string>();
    const stSet = new Set<string>();
    let bestTier: 1 | 2 | 3 | 4 = 4;

    for (const p of officialPeople.rows) {
      const t = p.evidence_tier as 1 | 2 | 3 | 4;
      if (t < bestTier) bestTier = t;
      const st = p.source_type ?? "sec_edgar";
      stSet.add(st);
      indep.add(`${st}:${p.publisher_group ?? p.source_id ?? "sec_gov"}`);
      const disclosedMs = Date.parse(p.disclosed_at);
      const rawPubMs = p.raw_published_at ? Date.parse(p.raw_published_at) : Number.NaN;
      const effectiveRefPublishedAt =
        Number.isFinite(rawPubMs) && (!Number.isFinite(disclosedMs) || rawPubMs >= disclosedMs)
          ? new Date(rawPubMs).toISOString()
          : new Date(p.disclosed_at).toISOString();
      refs.push({
        chunkId: p.chunk_id ? Number(p.chunk_id) : undefined,
        rawItemId: p.raw_item_id ? Number(p.raw_item_id) : undefined,
        sourceName: p.source_name ?? "SEC EDGAR",
        sourceType: st,
        credibilityTier: t,
        url: p.source_url ?? "https://data.sec.gov",
        locationRef: p.location_ref ?? `people_timeline:${p.id}`,
        publishedAt: effectiveRefPublishedAt,
      });
    }
    for (const c of secondaryPeople.rows) {
      const t = c.credibility_tier as 1 | 2 | 3 | 4;
      if (t < bestTier) bestTier = t;
      stSet.add(c.source_type);
      indep.add(`${c.source_type}:${c.publisher_group ?? c.source_id}`);
      refs.push({
        chunkId: Number(c.chunk_id),
        rawItemId: Number(c.raw_item_id),
        sourceName: c.source_name,
        sourceType: c.source_type,
        credibilityTier: t,
        url: c.url,
        locationRef: c.location_ref,
        publishedAt: new Date(c.published_at).toISOString(),
      });
    }
    const sourceTypes = Array.from(stSet);
    const earliest = Math.min(...refs.map((r) => Date.parse(r.publishedAt)));
    emitted.push(
      await upsertSignal(pool, {
        signalKey: `${company.ticker}:people_org_change:${asOfIso}:official-timeline`,
        companyId: company.id,
        ticker: company.ticker,
        signalType: "people_org_change",
        asOfDate: options.asOfDate,
        eventWindowStart: new Date(earliest),
        eventWindowEnd: options.asOfDate,
        independentSourceCount: indep.size,
        sourceTypes,
        bestCredibilityTier: bestTier,
        confidence: computeSignalConfidence(bestTier, sourceTypes.length, tier4MaxConfidence),
        whatHappened: `${company.ticker} 存在 ${officialPeople.rows.length} 条官方高管/董事变动披露${secondaryPeople.rows.length > 0 ? `并有 ${secondaryPeople.rows.length} 条外部关联证据印证` : ""}。`,
        whyFollowUp: "核心高管或技术负责人变动直接影响治理稳定性与研发路线执行。",
        counterEvidence: "需核查具体公告正文以区分常规治理轮换与异常离职。",
        evidenceRefs: refs,
        metadata: { officialCount: officialPeople.rows.length, corroboratingCount: secondaryPeople.rows.length },
      }),
    );
  } else if (secondaryPeople.rows.length > 0) {
    const bestTier = Math.min(...secondaryPeople.rows.map((r) => r.credibility_tier)) as 1 | 2 | 3 | 4;
    const sourceTypes = Array.from(new Set(secondaryPeople.rows.map((r) => r.source_type)));
    const indep = new Set(secondaryPeople.rows.map((r) => `${r.source_type}:${r.publisher_group ?? r.source_id}`));
    emitted.push(
      await upsertSignal(pool, {
        signalKey: `${company.ticker}:people_org_change:${asOfIso}:non-sec-mentions`,
        companyId: company.id,
        ticker: company.ticker,
        signalType: "people_org_change",
        asOfDate: options.asOfDate,
        eventWindowStart: new Date(options.asOfDate.getTime() - 30 * 24 * 3600 * 1000),
        eventWindowEnd: options.asOfDate,
        independentSourceCount: indep.size,
        sourceTypes,
        bestCredibilityTier: bestTier,
        confidence: computeSignalConfidence(bestTier, sourceTypes.length, tier4MaxConfidence),
        whatHappened: `${company.ticker} 过去 30 天在公开访谈/博客/社区中出现 ${secondaryPeople.rows.length} 条涉及关键人才或组织动向的线索。`,
        whyFollowUp: "关键研究者流向与团队扩张往往早于财报或正式产品发布反映战略重心转移。",
        counterEvidence:
          bestTier === 4
            ? "仅来自 Tier 4 社区来源（置信度封顶 <= 0.45），属未证实线索。"
            : "需进一步核实具体人员职级与净流入/流出方向。",
        evidenceRefs: secondaryPeople.rows.map((r) => ({
          chunkId: Number(r.chunk_id),
          rawItemId: Number(r.raw_item_id),
          sourceName: r.source_name,
          sourceType: r.source_type,
          credibilityTier: r.credibility_tier as 1 | 2 | 3 | 4,
          url: r.url,
          locationRef: r.location_ref,
          publishedAt: new Date(r.published_at).toISOString(),
        })),
        metadata: { officialCount: 0, corroboratingCount: secondaryPeople.rows.length },
      }),
    );
  }

  // 3. sentiment_shift (14d recent vs prior 30d baseline polarity scored across full article text)
  const sentimentRows = await pool.query<{
    window_bucket: "recent" | "baseline";
    chunk_id: string;
    raw_item_id: string;
    source_id: string;
    source_name: string;
    source_type: string;
    publisher_group: string | null;
    credibility_tier: number;
    url: string;
    location_ref: string;
    published_at: string;
    title: string;
    body_text: string;
  }>(
    `WITH dedup AS (
       SELECT DISTINCT ON (r.id)
         CASE
           WHEN r.published_at > ($2::timestamptz - INTERVAL '14 days') THEN 'recent'
           ELSE 'baseline'
         END AS window_bucket,
         ec.id AS chunk_id, r.id AS raw_item_id, s.id AS source_id, s.name AS source_name,
         s.source_type, s.publisher_group, s.credibility_tier, r.url, ec.location_ref,
         r.published_at::text AS published_at, r.published_at AS pub_ts, r.title, r.body_text
       FROM evidence_chunks ec
       JOIN raw_items r ON r.id = ec.raw_item_id
       JOIN sources s ON s.id = r.source_id
       WHERE ec.company_id = $1
         AND r.published_at <= $2::timestamptz
         AND r.published_at > ($2::timestamptz - INTERVAL '44 days')
       ORDER BY r.id, s.credibility_tier ASC, ec.id ASC
     ),
     ranked AS (
       SELECT *,
         ROW_NUMBER() OVER (PARTITION BY window_bucket ORDER BY credibility_tier ASC, pub_ts DESC, raw_item_id DESC) AS rn
       FROM dedup
     )
     SELECT window_bucket, chunk_id, raw_item_id, source_id, source_name, source_type,
            publisher_group, credibility_tier, url, location_ref, published_at, title, body_text
     FROM ranked
     WHERE rn <= 40
     ORDER BY window_bucket, credibility_tier ASC, pub_ts DESC, raw_item_id DESC`,
    [company.id, asOfIso],
  );

  const recentSent = sentimentRows.rows.filter((r) => r.window_bucket === "recent");
  const baseSent = sentimentRows.rows.filter((r) => r.window_bucket === "baseline");
  if (recentSent.length >= 3 && baseSent.length >= 2) {
    const scoredRecent = recentSent.map((item) => {
      const win = buildArticleScoringWindow(item.title, item.body_text);
      return {
        item,
        score: computeLexiconSentimentScore(win.text),
        scoredBodyEndOffset: win.scoredBodyEndOffset,
      };
    });
    const recentScore = Number(
      (scoredRecent.reduce((sum, s) => sum + s.score, 0) / scoredRecent.length).toFixed(3),
    );
    const baselineScore = Number(
      (
        baseSent.reduce(
          (sum, item) => sum + computeLexiconSentimentScore(buildArticleScoringWindow(item.title, item.body_text).text),
          0,
        ) / baseSent.length
      ).toFixed(3),
    );
    const delta = Number((recentScore - baselineScore).toFixed(3));

    if (Math.abs(delta) >= sentimentDeltaThreshold) {
      const shiftSign: 1 | -1 = delta >= 0 ? 1 : -1;
      // Prioritize recent articles that actually contribute in the direction of delta
      const directionalRecent = [...scoredRecent]
        .sort((a, b) => {
          const da = a.score * shiftSign;
          const db = b.score * shiftSign;
          if (db !== da) return db - da;
          if (a.item.credibility_tier !== b.item.credibility_tier) {
            return a.item.credibility_tier - b.item.credibility_tier;
          }
          return Date.parse(b.item.published_at) - Date.parse(a.item.published_at);
        });
      const positiveContributors = directionalRecent.filter((s) => s.score * shiftSign > 0);
      const selectedEntries = (positiveContributors.length > 0 ? positiveContributors : directionalRecent).slice(0, 10);
      const topRecent = selectedEntries.map((s) => s.item);
      const scoredBodyEndByRaw = new Map<number, number>(
        selectedEntries.map((s) => [Number(s.item.raw_item_id), s.scoredBodyEndOffset]),
      );
      const bestChunks = await selectBestContributingChunks(
        pool,
        company.id,
        topRecent.map((r) => Number(r.raw_item_id)),
        scoredBodyEndByRaw,
        computeLexiconSentimentScore,
        shiftSign,
      );
      const bestTier = Math.min(...topRecent.map((r) => r.credibility_tier)) as 1 | 2 | 3 | 4;
      const sourceTypes = Array.from(new Set(topRecent.map((r) => r.source_type)));
      const indep = new Set(topRecent.map((r) => `${r.source_type}:${r.publisher_group ?? r.source_id}`));
      const direction = delta > 0 ? "正向转暖" : "负面转冷";

      emitted.push(
        await upsertSignal(pool, {
          signalKey: `${company.ticker}:sentiment_shift:${asOfIso}:14d-vs-30d`,
          companyId: company.id,
          ticker: company.ticker,
          signalType: "sentiment_shift",
          asOfDate: options.asOfDate,
          eventWindowStart: new Date(options.asOfDate.getTime() - 14 * 24 * 3600 * 1000),
          eventWindowEnd: options.asOfDate,
          independentSourceCount: indep.size,
          sourceTypes,
          bestCredibilityTier: bestTier,
          confidence: computeSignalConfidence(bestTier, sourceTypes.length, tier4MaxConfidence),
          whatHappened: `${company.ticker} 过去 14 天多源舆情情绪均值（${recentScore >= 0 ? "+" : ""}${recentScore}）较前 30 天基线（${baselineScore >= 0 ? "+" : ""}${baselineScore}）出现${direction}（变化 ${delta >= 0 ? "+" : ""}${delta}，样本 ${recentSent.length} 对 ${baseSent.length} 条）。`,
          whyFollowUp: "跨源情绪方向拐点常领先于一致预期修正，需核实驱动情绪变化的实质基本面事件。",
          counterEvidence:
            bestTier === 4
              ? `当前样本主要来自 Tier 4 社区讨论（置信度上限 ${tier4MaxConfidence}），易受短期情绪放大影响，需官方证据印证。`
              : "词典极性统计可能受单一争议事件或标题措辞影响，需结合全文上下文复核。",
          evidenceRefs: topRecent.map((r) => {
            const rid = Number(r.raw_item_id);
            const chosen = bestChunks.get(rid);
            return {
              chunkId: chosen?.chunkId ?? Number(r.chunk_id),
              rawItemId: rid,
              sourceName: r.source_name,
              sourceType: r.source_type,
              credibilityTier: r.credibility_tier as 1 | 2 | 3 | 4,
              url: r.url,
              locationRef: chosen?.locationRef ?? r.location_ref,
              publishedAt: new Date(r.published_at).toISOString(),
            };
          }),
          metadata: { recentScore, baselineScore, delta, recentCount: recentSent.length, baselineCount: baseSent.length },
        }),
      );
    }
  }

  // 4. management_tone_shift (Strictly official company/executive channels: SEC EDGAR, official_blog, official YouTube, verified executive X)
  const toneRows = await pool.query<{
    window_bucket: "recent" | "baseline";
    chunk_id: string;
    raw_item_id: string;
    source_id: string;
    source_name: string;
    source_type: string;
    publisher_group: string | null;
    credibility_tier: number;
    url: string;
    location_ref: string;
    published_at: string;
    title: string;
    body_text: string;
  }>(
    `WITH dedup AS (
       SELECT DISTINCT ON (r.id)
         CASE
           WHEN r.published_at > ($2::timestamptz - INTERVAL '30 days') THEN 'recent'
           ELSE 'baseline'
         END AS window_bucket,
         ec.id AS chunk_id, r.id AS raw_item_id, s.id AS source_id, s.name AS source_name,
         s.source_type, s.publisher_group, s.credibility_tier, r.url, ec.location_ref,
         r.published_at::text AS published_at, r.published_at AS pub_ts, r.title, r.body_text
       FROM evidence_chunks ec
       JOIN raw_items r ON r.id = ec.raw_item_id
       JOIN sources s ON s.id = r.source_id
       WHERE ec.company_id = $1
         AND (
           (s.source_type = 'sec_edgar' AND (r.event_cluster_id LIKE 'sec:' || $3 || ':%' OR r.title LIKE $3 || ' SEC %'))
           OR (s.source_type = 'rss' AND COALESCE(s.config->>'kind', '') = 'official_blog' AND (s.config->'company_tickers') ? $3)
           OR (s.source_type = 'youtube' AND COALESCE(r.metadata->>'isOfficialChannel', 'false') = 'true' AND (r.metadata->'officialTickers') ? $3)
           OR (s.source_type = 'twitter_x' AND COALESCE(r.metadata->>'isOfficialExecutive', 'false') = 'true' AND (r.metadata->'officialTickers') ? $3)
         )
         AND r.published_at <= $2::timestamptz
         AND r.published_at > ($2::timestamptz - INTERVAL '120 days')
       ORDER BY r.id, s.credibility_tier ASC, ec.id ASC
     ),
     ranked AS (
       SELECT *,
         ROW_NUMBER() OVER (PARTITION BY window_bucket ORDER BY credibility_tier ASC, pub_ts DESC, raw_item_id DESC) AS rn
       FROM dedup
     )
     SELECT window_bucket, chunk_id, raw_item_id, source_id, source_name, source_type,
            publisher_group, credibility_tier, url, location_ref, published_at, title, body_text
     FROM ranked
     WHERE rn <= 30
     ORDER BY window_bucket, credibility_tier ASC, pub_ts DESC, raw_item_id DESC`,
    [company.id, asOfIso, company.ticker],
  );

  const recentTone = toneRows.rows.filter((r) => r.window_bucket === "recent");
  const baseTone = toneRows.rows.filter((r) => r.window_bucket === "baseline");
  if (recentTone.length >= 2 && baseTone.length >= 2) {
    const scoredRecentTone = recentTone.map((item) => {
      const win = buildArticleScoringWindow(item.title, item.body_text);
      return {
        item,
        score: computeManagementToneScore(win.text),
        scoredBodyEndOffset: win.scoredBodyEndOffset,
      };
    });
    const recentScore = Number(
      (scoredRecentTone.reduce((sum, s) => sum + s.score, 0) / scoredRecentTone.length).toFixed(3),
    );
    const baselineScore = Number(
      (
        baseTone.reduce(
          (sum, item) => sum + computeManagementToneScore(buildArticleScoringWindow(item.title, item.body_text).text),
          0,
        ) / baseTone.length
      ).toFixed(3),
    );
    const delta = Number((recentScore - baselineScore).toFixed(3));

    if (Math.abs(delta) >= toneDeltaThreshold) {
      const shiftSign: 1 | -1 = delta >= 0 ? 1 : -1;
      const directionalTone = [...scoredRecentTone].sort((a, b) => {
        const da = a.score * shiftSign;
        const db = b.score * shiftSign;
        if (db !== da) return db - da;
        if (a.item.credibility_tier !== b.item.credibility_tier) {
          return a.item.credibility_tier - b.item.credibility_tier;
        }
        return Date.parse(b.item.published_at) - Date.parse(a.item.published_at);
      });
      const positiveContributors = directionalTone.filter((s) => s.score * shiftSign > 0);
      const selectedEntries = (positiveContributors.length > 0 ? positiveContributors : directionalTone).slice(0, 8);
      const topRecent = selectedEntries.map((s) => s.item);
      const scoredBodyEndByRaw = new Map<number, number>(
        selectedEntries.map((s) => [Number(s.item.raw_item_id), s.scoredBodyEndOffset]),
      );
      const bestChunks = await selectBestContributingChunks(
        pool,
        company.id,
        topRecent.map((r) => Number(r.raw_item_id)),
        scoredBodyEndByRaw,
        computeManagementToneScore,
        shiftSign,
      );
      const bestTier = Math.min(...topRecent.map((r) => r.credibility_tier)) as 1 | 2 | 3 | 4;
      const sourceTypes = Array.from(new Set(topRecent.map((r) => r.source_type)));
      const indep = new Set(topRecent.map((r) => `${r.source_type}:${r.publisher_group ?? r.source_id}`));
      const toneLabel = delta > 0 ? "更趋积极扩张" : "更趋审慎约束";

      emitted.push(
        await upsertSignal(pool, {
          signalKey: `${company.ticker}:management_tone_shift:${asOfIso}:30d-vs-90d`,
          companyId: company.id,
          ticker: company.ticker,
          signalType: "management_tone_shift",
          asOfDate: options.asOfDate,
          eventWindowStart: new Date(options.asOfDate.getTime() - 30 * 24 * 3600 * 1000),
          eventWindowEnd: options.asOfDate,
          independentSourceCount: indep.size,
          sourceTypes,
          bestCredibilityTier: bestTier,
          confidence: computeSignalConfidence(bestTier, sourceTypes.length, tier4MaxConfidence),
          whatHappened: `${company.ticker} 过去 30 天一手官方与高管口径（${recentScore >= 0 ? "+" : ""}${recentScore}）较前 90 天基线（${baselineScore >= 0 ? "+" : ""}${baselineScore}）${toneLabel}（变化 ${delta >= 0 ? "+" : ""}${delta}）。`,
          whyFollowUp: "管理层与一手官方口径的边际变化常反映供给瓶颈、资本开支节奏或需求景气度的内部判断。",
          counterEvidence: "需结合同期产品发布节奏或财报季节性因素，区分常规风险披露措辞与真实指引调整。",
          evidenceRefs: topRecent.map((r) => {
            const rid = Number(r.raw_item_id);
            const chosen = bestChunks.get(rid);
            return {
              chunkId: chosen?.chunkId ?? Number(r.chunk_id),
              rawItemId: rid,
              sourceName: r.source_name,
              sourceType: r.source_type,
              credibilityTier: r.credibility_tier as 1 | 2 | 3 | 4,
              url: r.url,
              locationRef: chosen?.locationRef ?? r.location_ref,
              publishedAt: new Date(r.published_at).toISOString(),
            };
          }),
          metadata: { recentScore, baselineScore, delta, recentCount: recentTone.length, baselineCount: baseTone.length },
        }),
      );
    }
  }

  return emitted;
}
