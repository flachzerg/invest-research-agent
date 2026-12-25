import { createHash } from "node:crypto";
import type { CompanyRecord } from "./types.js";

export interface EvidenceChunkDraft {
  locationRef: string;
  quoteText: string;
  charStart: number;
  charEnd: number;
  topicTags: string[];
}

export function computeContentHash(sourceType: string, canonicalKey: string, bodyText: string): string {
  const normalizedBody = bodyText.replace(/\s+/gu, " ").trim();
  return createHash("sha256")
    .update(`${sourceType}|${canonicalKey.trim()}|${normalizedBody}`)
    .digest("hex");
}

export function stripHtmlToText(raw: string): string {
  if (!raw) return "";
  const decoded = raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr|section|article)>/gi, "\n\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#8217;/gi, "’")
    .replace(/&#8220;/gi, "“")
    .replace(/&#8221;/gi, "”")
    .replace(/&#8211;/gi, "–")
    .replace(/&#8212;/gi, "—");

  return decoded
    .split(/\r?\n\s*\r?\n+/)
    .map((para) => para.replace(/[ \t\r\n]+/g, " ").trim())
    .filter((para) => para.length > 0)
    .join("\n\n");
}

const TOPIC_RULES: Array<{ tag: string; pattern: RegExp }> = [
  { tag: "capex", pattern: /\b(capex|capital expenditure|data\s*center|infrastructure spend)\b/i },
  { tag: "compute", pattern: /\b(gpu|blackwell|hopper|h100|b200|compute|tpu|cowos|cluster|inference|training)\b/i },
  { tag: "model_roadmap", pattern: /\b(model|gpt-?[456]|o[13]|llama|gemini|claude|roadmap|release|benchmark)\b/i },
  { tag: "commercialization", pattern: /\b(revenue|arr|pricing|enterprise|subscription|monetiz|customer|booking)\b/i },
  { tag: "regulation", pattern: /\b(antitrust|export control|ftc|doj|sec|regulation|tariff|sanction|eu ai act)\b/i },
  { tag: "supply_chain", pattern: /\b(tsmc|foundry|wafer|packaging|hbm|sk hynix|supply chain|shortage|lead time)\b/i },
  { tag: "leadership", pattern: /\b(ceo|cfo|cto|board|director|executive|item 5\.02|governance|compensation)\b/i },
  { tag: "talent_flow", pattern: /\b(hired|joined|resign|depart|left|layoff|reorg|researcher|poach|vp of)\b/i },
  { tag: "culture", pattern: /\b(culture|safety|alignment|internal|dispute|open letter|morale|decision)\b/i },
  { tag: "financials", pattern: /\b(10-k|10-q|8-k|earnings|gross margin|operating income|free cash flow|guidance)\b/i },
];

export function inferTopicTags(text: string): string[] {
  const tags: string[] = [];
  for (const rule of TOPIC_RULES) {
    if (rule.pattern.test(text)) tags.push(rule.tag);
  }
  return tags.length > 0 ? tags : ["general"];
}

/**
 * Splits bodyText preserving exact slice invariant:
 *   bodyText.slice(charStart, charEnd) === quoteText
 */
export function chunkBodyText(
  bodyText: string,
  locatorPrefix: string,
  maxChunkChars = 1200,
): EvidenceChunkDraft[] {
  if (!bodyText || bodyText.trim().length === 0) return [];

  const chunks: EvidenceChunkDraft[] = [];
  const paragraphRe = /[^\n]+(?:\n(?!\n)[^\n]+)*/g;
  let match: RegExpExecArray | null;
  let paraIdx = 0;

  while ((match = paragraphRe.exec(bodyText)) !== null) {
    const rawStart = match.index;
    const rawText = match[0];
    const leadTrim = rawText.length - rawText.trimStart().length;
    const trailTrim = rawText.length - rawText.trimEnd().length;
    const start = rawStart + leadTrim;
    const end = rawStart + rawText.length - trailTrim;
    if (end <= start) continue;

    paraIdx += 1;
    if (end - start <= maxChunkChars) {
      const quoteText = bodyText.slice(start, end);
      chunks.push({
        locationRef: `${locatorPrefix}:p${paraIdx}`,
        quoteText,
        charStart: start,
        charEnd: end,
        topicTags: inferTopicTags(quoteText),
      });
    } else {
      let cursor = start;
      let part = 0;
      while (cursor < end) {
        part += 1;
        let sliceEnd = Math.min(cursor + maxChunkChars, end);
        if (sliceEnd < end) {
          const windowText = bodyText.slice(cursor, sliceEnd);
          const lastBoundary = Math.max(
            windowText.lastIndexOf(". "),
            windowText.lastIndexOf("。"),
            windowText.lastIndexOf(" "),
          );
          if (lastBoundary > Math.floor(maxChunkChars * 0.5)) {
            sliceEnd = cursor + lastBoundary + 1;
          }
        }
        while (cursor < sliceEnd && /\s/.test(bodyText[cursor] ?? "")) cursor++;
        let trimmedEnd = sliceEnd;
        while (trimmedEnd > cursor && /\s/.test(bodyText[trimmedEnd - 1] ?? "")) trimmedEnd--;
        if (trimmedEnd > cursor) {
          const quoteText = bodyText.slice(cursor, trimmedEnd);
          chunks.push({
            locationRef: `${locatorPrefix}:p${paraIdx}.${part}`,
            quoteText,
            charStart: cursor,
            charEnd: trimmedEnd,
            topicTags: inferTopicTags(quoteText),
          });
        }
        cursor = sliceEnd;
      }
    }
  }

  return chunks;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function matchCompaniesForItem(
  title: string,
  bodyText: string,
  companies: CompanyRecord[],
  extraAliasesByCompanyId: Map<number, string[]>,
  hintTickers?: string[],
): CompanyRecord[] {
  const haystack = `${title}\n${bodyText}`;
  const matched = new Map<number, CompanyRecord>();

  if (hintTickers && hintTickers.length === 1) {
    const single = companies.find((c) => c.ticker === hintTickers[0]);
    if (single) matched.set(single.id, single);
  }

  for (const company of companies) {
    if (matched.has(company.id)) continue;
    const terms = new Set<string>([
      company.ticker,
      company.name,
      ...company.aliases,
      ...(extraAliasesByCompanyId.get(company.id) ?? []),
    ]);

    for (const term of terms) {
      const cleaned = term.trim();
      if (cleaned.length < 2) continue;
      const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(cleaned)}(?![A-Za-z0-9])`, "i");
      if (re.test(haystack)) {
        matched.set(company.id, company);
        break;
      }
    }
  }

  return Array.from(matched.values());
}
