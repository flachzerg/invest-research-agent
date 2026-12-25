import { computeContentHash, stripHtmlToText } from "../chunker.js";
import { fetchWithRetry, HostRateLimiter } from "../http.js";
import type {
  AdapterFetchContext,
  AdapterFetchResult,
  NormalizedRawItem,
  SourceAdapter,
} from "../types.js";

interface HnHit {
  objectID?: string;
  title?: string | null;
  story_title?: string | null;
  url?: string | null;
  story_url?: string | null;
  story_text?: string | null;
  comment_text?: string | null;
  author?: string | null;
  created_at?: string | null;
  points?: number | null;
  num_comments?: number | null;
}

export class HackerNewsAdapter implements SourceAdapter {
  readonly sourceType = "hacker_news";
  readonly name = "Hacker News Algolia";
  private readonly rateLimiter = new HostRateLimiter(150);

  async fetch(ctx: AdapterFetchContext): Promise<AdapterFetchResult> {
    const source = ctx.sources.find((s) => s.sourceType === "hacker_news" && s.enabled);
    if (!source) return { rawItems: [], financialMetrics: [], peopleEvents: [], errors: [] };

    const hitsPerPage =
      typeof source.config.hits_per_page === "number" && source.config.hits_per_page > 0
        ? source.config.hits_per_page
        : 20;

    const rawItems: NormalizedRawItem[] = [];
    const errors: string[] = [];

    for (const company of ctx.companies) {
      const searchQuery = company.aliases[0] || company.name;
      const params = new URLSearchParams({
        query: searchQuery,
        tags: "story",
        hitsPerPage: String(hitsPerPage),
      });
      if (ctx.since) {
        params.set("numericFilters", `created_at_i>=${Math.floor(ctx.since.getTime() / 1000)}`);
      }

      try {
        const res = await fetchWithRetry(
          `${source.url}?${params.toString()}`,
          { headers: { Accept: "application/json" } },
          { rateLimiter: this.rateLimiter, fetchImpl: ctx.fetchImpl },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status} querying HN Algolia for ${company.ticker}`);
        const data = (await res.json()) as { hits?: HnHit[] };
        for (const hit of data.hits ?? []) {
          const objectId = hit.objectID?.trim();
          const title = (hit.title || hit.story_title || "").trim();
          if (!objectId || !title) continue;

          const publishedAt = hit.created_at
            ? new Date(hit.created_at).toISOString()
            : new Date().toISOString();
          const hnUrl = `https://news.ycombinator.com/item?id=${objectId}`;
          const linkedUrl = hit.url || hit.story_url || null;
          const storyBody = stripHtmlToText(hit.story_text || hit.comment_text || "");
          const bodyText = [
            title,
            storyBody,
            `Hacker News discussion by ${hit.author ?? "unknown"} (${hit.points ?? 0} points, ${hit.num_comments ?? 0} comments).${linkedUrl ? ` External link: ${linkedUrl}` : ""}`,
          ]
            .filter(Boolean)
            .join("\n\n");
          const contentHash = computeContentHash("hacker_news", objectId, bodyText);

          rawItems.push({
            sourceId: source.id,
            sourceType: "hacker_news",
            externalId: objectId,
            contentHash,
            eventClusterId: linkedUrl ? `url:${linkedUrl}` : `hn:${objectId}`,
            title,
            author: hit.author ?? null,
            publishedAt,
            url: hnUrl,
            bodyText,
            locatorPrefix: `hn:item:${objectId}`,
            companyTickersHint: [company.ticker],
            metadata: { points: hit.points ?? 0, numComments: hit.num_comments ?? 0, linkedUrl },
          });
        }
      } catch (err) {
        errors.push(`HN Algolia failed for ${company.ticker}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return { rawItems, financialMetrics: [], peopleEvents: [], errors };
  }
}
