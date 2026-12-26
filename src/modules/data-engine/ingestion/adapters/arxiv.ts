import { XMLParser } from "fast-xml-parser";
import { computeContentHash, stripHtmlToText } from "../chunker.js";
import { fetchWithRetry, HostRateLimiter } from "../http.js";
import type {
  AdapterFetchContext,
  AdapterFetchResult,
  NormalizedRawItem,
  SourceAdapter,
} from "../types.js";

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function textOf(val: unknown): string {
  if (typeof val === "string") return val;
  if (typeof val === "number") return String(val);
  if (val && typeof val === "object") {
    const rec = val as Record<string, unknown>;
    if (typeof rec["#text"] === "string") return rec["#text"];
  }
  return "";
}

export interface ParsedArxivPaper {
  paperId: string;
  title: string;
  authors: string[];
  firstPublishedAt: string;
  updatedAt: string | null;
  publishedAt: string;
  url: string;
  summary: string;
  categories: string[];
}

export function parseArxivAtomXml(xml: string): ParsedArxivPaper[] {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    trimValues: true,
    parseTagValue: false,
  });
  const parsed = parser.parse(xml) as { feed?: { entry?: unknown } };
  const papers: ParsedArxivPaper[] = [];

  for (const raw of asArray(parsed.feed?.entry)) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const rawId = textOf(entry.id).trim();
    const paperId = rawId.replace(/^https?:\/\/arxiv\.org\/abs\//i, "").trim();
    const title = stripHtmlToText(textOf(entry.title)).replace(/\s+/g, " ").trim();
    const summary = stripHtmlToText(textOf(entry.summary)).replace(/\s+/g, " ").trim();
    if (!paperId || !title) continue;

    const authors = asArray(entry.author)
      .map((a) => (typeof a === "object" && a !== null ? stripHtmlToText(textOf((a as Record<string, unknown>).name)) : ""))
      .filter(Boolean);
    const categories = asArray(entry.category)
      .map((c) => (typeof c === "object" && c !== null ? String((c as Record<string, unknown>)["@_term"] ?? "") : ""))
      .filter(Boolean);

    const pubRaw = textOf(entry.published);
    const updRaw = textOf(entry.updated);
    const pubDate = pubRaw ? new Date(pubRaw) : null;
    const updDate = updRaw ? new Date(updRaw) : null;
    const validPub = pubDate && !Number.isNaN(pubDate.getTime()) ? pubDate : null;
    const validUpd = updDate && !Number.isNaN(updDate.getTime()) ? updDate : null;
    const firstPublishedAt = (validPub ?? validUpd ?? new Date()).toISOString();
    const updatedAt = validUpd ? validUpd.toISOString() : null;
    // arXiv Atom XML serves the latest revision's abstract; use the later of published/updated as
    // effective content availability timestamp to prevent revised v2+ text from leaking before its release.
    const effectiveDate =
      validUpd && (!validPub || validUpd.getTime() > validPub.getTime())
        ? validUpd
        : (validPub ?? new Date());
    const publishedAt = effectiveDate.toISOString();
    const url = rawId.startsWith("http") ? rawId : `https://arxiv.org/abs/${paperId}`;

    papers.push({ paperId, title, authors, firstPublishedAt, updatedAt, publishedAt, url, summary, categories });
  }

  return papers;
}

const ARXIV_QUERY_BY_TICKER: Record<string, string> = {
  NVDA: 'all:"NVIDIA" AND (cat:cs.AI OR cat:cs.LG OR cat:cs.AR)',
  OPENAI: 'all:"OpenAI" AND (cat:cs.AI OR cat:cs.CL OR cat:cs.LG)',
  GOOGL: '(all:"DeepMind" OR all:"Gemini") AND (cat:cs.AI OR cat:cs.LG)',
  META: '(all:"Meta AI" OR all:"Llama") AND (cat:cs.AI OR cat:cs.CL OR cat:cs.LG)',
  MSFT: 'all:"Microsoft Research" AND (cat:cs.AI OR cat:cs.LG OR cat:cs.CL)',
  TSM: '(all:"TSMC" OR all:"CoWoS") AND (cat:cs.AR OR cat:eess.SP OR cat:cond-mat.mes-hall)',
};

export class ArxivAdapter implements SourceAdapter {
  readonly sourceType = "arxiv";
  readonly name = "arXiv Research Papers";
  private readonly rateLimiter = new HostRateLimiter(1200);

  async fetch(ctx: AdapterFetchContext): Promise<AdapterFetchResult> {
    const source = ctx.sources.find((s) => s.sourceType === "arxiv" && s.enabled);
    if (!source) return { rawItems: [], financialMetrics: [], peopleEvents: [], errors: [] };

    const maxResults =
      typeof source.config.max_results === "number" && source.config.max_results > 0
        ? Math.min(source.config.max_results, 15)
        : 8;

    const rawItems: NormalizedRawItem[] = [];
    const errors: string[] = [];

    for (const company of ctx.companies) {
      const searchQuery =
        ARXIV_QUERY_BY_TICKER[company.ticker] ?? `all:"${company.aliases[0] || company.name}"`;
      const params = new URLSearchParams({
        search_query: searchQuery,
        start: "0",
        max_results: String(maxResults),
        sortBy: "submittedDate",
        sortOrder: "descending",
      });

      try {
        const res = await fetchWithRetry(
          `${source.url}?${params.toString()}`,
          { headers: { "User-Agent": ctx.secUserAgent, Accept: "application/atom+xml, application/xml" } },
          { rateLimiter: this.rateLimiter, fetchImpl: ctx.fetchImpl, timeoutMs: 12_000, maxRetries: 1 },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status} querying arXiv for ${company.ticker}`);
        const xml = await res.text();
        const papers = parseArxivAtomXml(xml);

        for (const paper of papers) {
          if (ctx.since && new Date(paper.publishedAt) < ctx.since) continue;
          const authorLine = paper.authors.length > 0 ? `Authors: ${paper.authors.slice(0, 10).join(", ")}.` : "";
          const bodyText = [paper.title, authorLine, paper.summary].filter(Boolean).join("\n\n");
          const contentHash = computeContentHash("arxiv", paper.paperId, bodyText);

          rawItems.push({
            sourceId: source.id,
            sourceType: "arxiv",
            externalId: paper.paperId,
            contentHash,
            eventClusterId: `arxiv:${paper.paperId}`,
            title: paper.title,
            author: paper.authors.slice(0, 3).join(", ") || "arXiv",
            publishedAt: paper.publishedAt,
            url: paper.url,
            bodyText,
            locatorPrefix: `arxiv:${paper.paperId}`,
            companyTickersHint: [company.ticker],
            metadata: {
              paperId: paper.paperId,
              authorCount: paper.authors.length,
              categories: paper.categories,
              firstPublishedAt: paper.firstPublishedAt,
              versionUpdatedAt: paper.updatedAt,
            },
          });
        }
      } catch (err) {
        errors.push(`arXiv failed for ${company.ticker}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return { rawItems, financialMetrics: [], peopleEvents: [], errors };
  }
}
