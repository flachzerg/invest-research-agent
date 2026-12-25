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

function extractTextField(val: unknown): string {
  if (typeof val === "string") return val;
  if (typeof val === "number") return String(val);
  if (val && typeof val === "object") {
    const obj = val as Record<string, unknown>;
    if (typeof obj["#text"] === "string") return obj["#text"];
    if (typeof obj["@_href"] === "string") return obj["@_href"];
  }
  return "";
}

function extractAtomLink(linkField: unknown): string {
  for (const item of asArray(linkField)) {
    if (typeof item === "string") return item;
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      if (rec["@_rel"] === "alternate" && typeof rec["@_href"] === "string") return rec["@_href"];
      if (typeof rec["@_href"] === "string") return rec["@_href"];
    }
  }
  return "";
}

export interface ParsedFeedEntry {
  externalId: string;
  title: string;
  author: string | null;
  publishedAt: string;
  url: string;
  bodyText: string;
}

export function parseRssOrAtomXml(xml: string, fallbackUrl: string): ParsedFeedEntry[] {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    trimValues: true,
    parseTagValue: false,
  });

  const parsed = parser.parse(xml) as Record<string, unknown>;
  const entries: ParsedFeedEntry[] = [];

  const rss = parsed.rss as { channel?: { item?: unknown } } | undefined;
  const rdf = parsed["rdf:RDF"] as { item?: unknown } | undefined;
  for (const raw of asArray(rss?.channel?.item ?? rdf?.item)) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const title = stripHtmlToText(extractTextField(item.title));
    const link = extractTextField(item.link) || fallbackUrl;
    const guid = extractTextField(item.guid) || link || title;
    const pubRaw =
      extractTextField(item.pubDate) || extractTextField(item["dc:date"]) || extractTextField(item.published);
    const pubDate = pubRaw ? new Date(pubRaw) : new Date();
    const publishedAt = Number.isNaN(pubDate.getTime()) ? new Date().toISOString() : pubDate.toISOString();
    const author = stripHtmlToText(extractTextField(item["dc:creator"]) || extractTextField(item.author)) || null;
    const contentRaw =
      extractTextField(item["content:encoded"]) ||
      extractTextField(item.description) ||
      extractTextField(item["itunes:summary"]) ||
      title;
    const bodyText = stripHtmlToText(contentRaw) || title;
    if (!title && !bodyText) continue;

    entries.push({
      externalId: guid,
      title: title || "Untitled RSS Entry",
      author,
      publishedAt,
      url: link,
      bodyText: title && !bodyText.includes(title) ? `${title}\n\n${bodyText}` : bodyText,
    });
  }

  const feed = parsed.feed as { entry?: unknown } | undefined;
  for (const raw of asArray(feed?.entry)) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const title = stripHtmlToText(extractTextField(entry.title));
    const link = extractAtomLink(entry.link) || fallbackUrl;
    const id = extractTextField(entry.id) || link || title;
    const pubRaw = extractTextField(entry.published) || extractTextField(entry.updated);
    const pubDate = pubRaw ? new Date(pubRaw) : new Date();
    const publishedAt = Number.isNaN(pubDate.getTime()) ? new Date().toISOString() : pubDate.toISOString();
    const authorObj = entry.author as Record<string, unknown> | undefined;
    const author = stripHtmlToText(extractTextField(authorObj?.name ?? entry.author)) || null;
    const contentRaw = extractTextField(entry.content) || extractTextField(entry.summary) || title;
    const bodyText = stripHtmlToText(contentRaw) || title;
    if (!title && !bodyText) continue;

    entries.push({
      externalId: id,
      title: title || "Untitled Atom Entry",
      author,
      publishedAt,
      url: link,
      bodyText: title && !bodyText.includes(title) ? `${title}\n\n${bodyText}` : bodyText,
    });
  }

  return entries;
}

export class RssAdapter implements SourceAdapter {
  readonly sourceType: string;
  readonly name: string;
  private readonly rateLimiter = new HostRateLimiter(200);

  constructor(sourceType: "rss" | "podcast" = "rss") {
    this.sourceType = sourceType;
    this.name = sourceType === "podcast" ? "Podcast RSS & Transcripts" : "Official Blogs RSS";
  }

  async fetch(ctx: AdapterFetchContext): Promise<AdapterFetchResult> {
    const targetTickers = new Set(ctx.companies.map((c) => c.ticker));
    const feeds = ctx.sources.filter((s) => s.sourceType === this.sourceType && s.enabled);

    const rawItems: NormalizedRawItem[] = [];
    const errors: string[] = [];

    for (const source of feeds) {
      const configuredTickers = Array.isArray(source.config.company_tickers)
        ? source.config.company_tickers.map((t) => String(t).toUpperCase())
        : [];
      if (configuredTickers.length > 0 && !configuredTickers.some((t) => targetTickers.has(t))) {
        continue;
      }

      try {
        const res = await fetchWithRetry(
          source.url,
          {
            headers: {
              "User-Agent": ctx.secUserAgent,
              Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
            },
          },
          { rateLimiter: this.rateLimiter, fetchImpl: ctx.fetchImpl },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${source.name}`);
        const xml = await res.text();
        const parsedEntries = parseRssOrAtomXml(xml, source.url).slice(0, 25);

        for (const entry of parsedEntries) {
          if (ctx.since && new Date(entry.publishedAt) < ctx.since) continue;
          const contentHash = computeContentHash(this.sourceType, entry.url || entry.externalId, entry.bodyText);
          rawItems.push({
            sourceId: source.id,
            sourceType: this.sourceType,
            externalId: entry.externalId,
            contentHash,
            eventClusterId: `${this.sourceType}:${entry.url || contentHash.slice(0, 16)}`,
            title: entry.title,
            author: entry.author ?? source.name,
            publishedAt: entry.publishedAt,
            url: entry.url,
            bodyText: entry.bodyText,
            locatorPrefix: this.sourceType === "podcast" ? "podcast" : "rss",
            companyTickersHint: configuredTickers,
            metadata: { feedName: source.name, kind: source.config.kind ?? this.sourceType },
          });
        }
      } catch (err) {
        errors.push(`Feed failed (${source.name}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return { rawItems, financialMetrics: [], peopleEvents: [], errors };
  }
}
