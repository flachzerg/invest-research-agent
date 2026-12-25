import type { EvidenceSearchRow } from "../data-engine/storage/queries.js";

const TIER_WEIGHTS: Record<1 | 2 | 3 | 4, number> = {
  1: 1.0,
  2: 0.85,
  3: 0.7,
  4: 0.45,
};

export interface RankedEvidenceItem extends EvidenceSearchRow {
  contextScore: number;
}

export function rankAndDiversifyEvidence(
  chunks: EvidenceSearchRow[],
  asOfDate: Date,
  options: {
    limit?: number;
    credibilityOverrides?: Map<string, 1 | 2 | 3 | 4>;
    decayLambda?: number;
  } = {},
): { retained: RankedEvidenceItem[]; prunedCount: number } {
  const limit = options.limit ?? 16;
  const lambda = options.decayLambda ?? 0.015;
  const asOfMs = asOfDate.getTime();

  const scored: RankedEvidenceItem[] = chunks.map((chunk) => {
    const effectiveTier = options.credibilityOverrides?.get(chunk.sourceName) ?? chunk.credibilityTier;
    const tierWeight = TIER_WEIGHTS[effectiveTier] ?? 0.45;
    const pubMs = Date.parse(chunk.publishedAt);
    const ageDays = Number.isFinite(pubMs) ? Math.max(0, (asOfMs - pubMs) / (1000 * 3600 * 24)) : 30;
    const recencyWeight = Math.exp(-lambda * ageDays);
    const relevanceBoost = 1 + Math.min(1, Math.max(0, chunk.rank));
    return {
      ...chunk,
      credibilityTier: effectiveTier,
      contextScore: Number((tierWeight * recencyWeight * relevanceBoost).toFixed(4)),
    };
  });

  scored.sort((a, b) => b.contextScore - a.contextScore || b.chunkId - a.chunkId);

  const distinctTypes = new Set(scored.map((s) => s.sourceType));
  if (distinctTypes.size < 2) {
    const retained = scored.slice(0, limit);
    return { retained, prunedCount: Math.max(0, scored.length - retained.length) };
  }

  const maxPerType = Math.max(1, Math.floor(limit * 0.5));
  const countsByType = new Map<string, number>();
  const retained: RankedEvidenceItem[] = [];
  const deferred: RankedEvidenceItem[] = [];

  for (const item of scored) {
    if (retained.length >= limit) break;
    const cur = countsByType.get(item.sourceType) ?? 0;
    if (cur < maxPerType) {
      retained.push(item);
      countsByType.set(item.sourceType, cur + 1);
    } else {
      deferred.push(item);
    }
  }

  for (const item of deferred) {
    if (retained.length >= limit) break;
    retained.push(item);
  }

  return { retained, prunedCount: Math.max(0, scored.length - retained.length) };
}

export function truncateToolOutputText(rawText: string, maxChars = 6000): string {
  if (rawText.length <= maxChars) return rawText;
  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const key of ["evidence", "metrics", "signals", "changes", "items"]) {
        if (Array.isArray(parsed[key])) {
          const original = parsed[key] as unknown[];
          const clone: Record<string, unknown> = { ...parsed };
          let keep = original.length;
          while (keep > 0) {
            keep = Math.floor(keep * 0.7);
            clone[key] = original.slice(0, keep);
            clone._truncated = true;
            clone._originalCount = original.length;
            clone._retainedCount = keep;
            const serialized = JSON.stringify(clone);
            if (serialized.length <= maxChars) return serialized;
          }
        }
      }
    }
  } catch {
    // Plain text fallback
  }
  const suffix = `\n...[TRUNCATED: exceeded ${maxChars} chars]`;
  return rawText.slice(0, Math.max(0, maxChars - suffix.length)) + suffix;
}
