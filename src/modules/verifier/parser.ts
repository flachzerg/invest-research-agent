export interface ParsedCitation {
  kind: "ev" | "fin" | "val";
  raw: string;
  id: number | null;
  valCase: "bull" | "base" | "bear" | null;
}

export interface ParsedClaim {
  lineNumber: number;
  text: string;
  citations: ParsedCitation[];
  tierTags: Array<"事实-官方披露" | "第三方观点" | "系统推断">;
  isAbstain: boolean;
}

export interface ParsedQuote {
  lineNumber: number;
  rawMatch: string;
  quoteText: string;
  evChunkIds: number[];
}

export interface ParsedNumericMention {
  lineNumber: number;
  lineText: string;
  rawText: string;
  value: number;
  isPercent: boolean;
  finIds: number[];
  valCases: Array<"bull" | "base" | "bear">;
}

export interface ParsedReport {
  bodyMarkdown: string;
  claims: ParsedClaim[];
  quotes: ParsedQuote[];
  numericMentions: ParsedNumericMention[];
}

const AUDIT_HEADING_RE =
  /^(?:---\r?\n+\s*)?##\s+(?:幻觉自查统计|证据附录|Hallucination Self-Audit|Evidence Appendix)(?:\s|$|（|\()/m;
const CITATION_RE = /\[(ev|fin):(\d+)\]|\[val:(bull|base|bear)\]/gi;
const TIER_TAG_RE = /\[(事实-官方披露|第三方观点|系统推断)\]/g;
const ABSTAIN_RE = /数据不足\/未知|数据不足|证据不足|暂无足够证据|暂无.*数据|缺少\s*SEC\s*定期财报|insufficient\s+evidence/i;
const FINANCIAL_CONTEXT_RE =
  /(营收|收入|revenue|毛利|毛利率|gross\s*margin|营业利润|operating\s*income|自由现金流|fcf|capex|资本开支|估值|enterprise\s*value|equity\s*value|市值|yoy|qoq|同比|环比|\[fin:\d+\]|\[val:(?:bull|base|bear)\])/i;

export function stripVerifierAppendices(markdown: string): string {
  const match = AUDIT_HEADING_RE.exec(markdown);
  if (!match || match.index === undefined) return markdown.trim();
  return markdown.slice(0, match.index).trim();
}

export function extractCitations(text: string): ParsedCitation[] {
  const out: ParsedCitation[] = [];
  const re = new RegExp(CITATION_RE.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1] && m[2]) {
      out.push({ kind: m[1].toLowerCase() as "ev" | "fin", raw: m[0], id: Number(m[2]), valCase: null });
    } else if (m[3]) {
      out.push({
        kind: "val",
        raw: m[0],
        id: null,
        valCase: m[3].toLowerCase() as "bull" | "base" | "bear",
      });
    }
  }
  return out;
}

export function extractTierTags(text: string): Array<"事实-官方披露" | "第三方观点" | "系统推断"> {
  const out: Array<"事实-官方披露" | "第三方观点" | "系统推断"> = [];
  const re = new RegExp(TIER_TAG_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1]) out.push(m[1] as "事实-官方披露" | "第三方观点" | "系统推断");
  }
  return out;
}

const isTableSep = (line: string) => /^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(line.trim());
const isTableHdr = (line: string, next: string | undefined) =>
  line.includes("|") && next !== undefined && isTableSep(next);

function parseNumericToken(rawNum: string, suffix: string): { value: number; isPercent: boolean } | null {
  const base = Number(rawNum.replace(/,/g, ""));
  if (!Number.isFinite(base)) return null;
  const s = suffix.trim().toLowerCase();
  if (s === "%" || s === "pct" || s === "pp" || s === "个百分点") return { value: base, isPercent: true };
  if (s === "t" || s === "trillion" || s === "万亿") return { value: base * 1e12, isPercent: false };
  if (s === "b" || s === "bn" || s === "billion" || s === "十亿") return { value: base * 1e9, isPercent: false };
  if (s === "亿") return { value: base * 1e8, isPercent: false };
  if (s === "m" || s === "mn" || s === "million" || s === "百万") return { value: base * 1e6, isPercent: false };
  if (s === "k" || s === "thousand") return { value: base * 1e3, isPercent: false };
  return { value: base, isPercent: false };
}

export function parseReportMarkdown(rawMarkdown: string): ParsedReport {
  const bodyMarkdown = stripVerifierAppendices(rawMarkdown);
  const lines = bodyMarkdown.split(/\r?\n/);

  const claims: ParsedClaim[] = [];
  const quotes: ParsedQuote[] = [];
  const numericMentions: ParsedNumericMention[] = [];

  let inCodeBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.startsWith("```")) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock || !trimmed) continue;
    if (/^#{1,6}\s+/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) continue;
    if (isTableSep(trimmed) || isTableHdr(trimmed, lines[i + 1])) continue;

    const lineNumber = i + 1;
    const citations = extractCitations(trimmed);
    const tierTags = extractTierTags(trimmed);
    const isAbstain = ABSTAIN_RE.test(trimmed);

    if (trimmed.length >= 16 || citations.length > 0 || tierTags.length > 0 || isAbstain) {
      claims.push({ lineNumber, text: trimmed, citations, tierTags, isAbstain });
    }

    const evIds = citations.filter((c) => c.kind === "ev" && c.id !== null).map((c) => c.id as number);
    if (evIds.length > 0) {
      const quoteRe = /"([^"\n]{8,400})"|“([^”\n]{8,400})”/g;
      let qm: RegExpExecArray | null;
      while ((qm = quoteRe.exec(trimmed)) !== null) {
        const qt = (qm[1] ?? qm[2] ?? "").trim();
        if (!qt || qt === "数据不足/未知" || qt.startsWith("[已拦截")) continue;
        quotes.push({ lineNumber, rawMatch: qm[0], quoteText: qt, evChunkIds: evIds });
      }
    }

    if (FINANCIAL_CONTEXT_RE.test(trimmed) && !isAbstain) {
      const finIds = citations.filter((c) => c.kind === "fin" && c.id !== null).map((c) => c.id as number);
      const valCases = citations
        .filter((c) => c.kind === "val" && c.valCase !== null)
        .map((c) => c.valCase as "bull" | "base" | "bear");

      const cleaned = trimmed
        .replace(CITATION_RE, " ")
        .replace(/\b20\d{2}-\d{2}-\d{2}\b/g, " ")
        .replace(/\bFY20\d{2}\b/gi, " ")
        .replace(/\bQ[1-4]\s*20\d{2}\b/gi, " ")
        .replace(/\b20\d{2}\s*Q[1-4]\b/gi, " ")
        .replace(/\bItem\s+\d+\.\d+\b/gi, " ")
        .replace(/\bTier\s+[1-4]\b/gi, " ");

      const numRe =
        /(?:\$\s*([+-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?|[+-]?\d+(?:\.\d+)?)\s*(T|B|Bn|M|Mn|K|trillion|billion|million|万亿|十亿|亿|百万)?)|(?:([+-]?\d+(?:\.\d+)?)\s*(%|pct|pp|个百分点))|(?:([+-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?|[+-]?\d+(?:\.\d+)?)\s*(trillion|billion|million|万亿美元|十亿美元|亿美元|百万美元|万亿|十亿|亿|百万))/gi;

      let nm: RegExpExecArray | null;
      while ((nm = numRe.exec(cleaned)) !== null) {
        const rawNum = nm[1] ?? nm[3] ?? nm[5];
        const rawSuffix = (nm[2] ?? nm[4] ?? nm[6] ?? "").replace(/美元$/, "");
        if (!rawNum) continue;
        const parsed = parseNumericToken(rawNum, rawSuffix);
        if (!parsed) continue;
        numericMentions.push({
          lineNumber,
          lineText: trimmed,
          rawText: nm[0].trim(),
          value: parsed.value,
          isPercent: parsed.isPercent,
          finIds,
          valCases,
        });
      }
    }
  }

  return { bodyMarkdown, claims, quotes, numericMentions };
}
