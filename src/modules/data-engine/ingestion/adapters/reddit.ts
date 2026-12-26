import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { computeContentHash, stripHtmlToText } from "../chunker.js";
import { fetchWithRetry, HostRateLimiter } from "../http.js";
import { parseRssOrAtomXml } from "./rss.js";
import type {
  AdapterFetchContext,
  AdapterFetchResult,
  NormalizedRawItem,
  SourceAdapter,
} from "../types.js";

export interface RedditSnapshotItem {
  externalId: string;
  subreddit: string;
  author?: string | null;
  title: string;
  publishedAt: string;
  url: string;
  bodyText: string;
  score?: number;
  numComments?: number;
  companyTickersHint?: string[];
}

interface RedditSnapshotFile {
  items?: RedditSnapshotItem[];
}

export class RedditAdapter implements SourceAdapter {
  readonly sourceType = "reddit";
  readonly name = "Reddit Tech Communities";
  private readonly rateLimiter = new HostRateLimiter(1200);

  constructor(
    private readonly snapshotPath = path.resolve(process.cwd(), "data", "snapshots", "reddit.json"),
  ) {}

  async fetch(ctx: AdapterFetchContext): Promise<AdapterFetchResult> {
    const source = ctx.sources.find((s) => s.sourceType === "reddit" && s.enabled);
    if (!source) return { rawItems: [], financialMetrics: [], peopleEvents: [], errors: [] };

    const targetTickers = new Set(ctx.companies.map((c) => c.ticker));
    const rawItems: NormalizedRawItem[] = [];
    const seenHashes = new Set<string>();
    const snapshotSubreddits = new Set<string>();
    const errors: string[] = [];

    // 1. Ingest locally collected public Reddit snapshot if available (e.g. via opencli/Playwright)
    if (existsSync(this.snapshotPath)) {
      try {
        const parsed = JSON.parse(await readFile(this.snapshotPath, "utf-8")) as RedditSnapshotFile;
        for (const item of parsed.items ?? []) {
          if (!item.externalId || !item.title || !item.url) continue;
          const publishedAt = Number.isNaN(Date.parse(item.publishedAt))
            ? new Date().toISOString()
            : new Date(item.publishedAt).toISOString();
          if (ctx.since && new Date(publishedAt) < ctx.since) continue;

          const hints = (item.companyTickersHint ?? []).map((t) => t.toUpperCase());
          if (hints.length > 0 && !hints.some((t) => targetTickers.has(t))) continue;

          const bodyText = stripHtmlToText(item.bodyText || item.title) || item.title;
          const contentHash = computeContentHash("reddit", item.externalId, bodyText);
          if (seenHashes.has(contentHash)) continue;
          seenHashes.add(contentHash);
          if (item.subreddit) snapshotSubreddits.add(item.subreddit.toLowerCase());

          rawItems.push({
            sourceId: source.id,
            sourceType: "reddit",
            externalId: item.externalId,
            contentHash,
            eventClusterId: `reddit:${item.subreddit}:${item.externalId}`,
            title: item.title,
            author: item.author ?? null,
            publishedAt,
            url: item.url,
            bodyText,
            locatorPrefix: `reddit:${item.subreddit}:${item.externalId}`,
            companyTickersHint: hints,
            metadata: {
              subreddit: item.subreddit,
              score: item.score ?? 0,
              numComments: item.numComments ?? 0,
              via: "snapshot",
            },
          });
        }
      } catch (err) {
        errors.push(`Reddit snapshot parse failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 2. Fetch live public subreddit RSS feeds when snapshot did not already populate or for incremental updates
    const subreddits = Array.isArray(source.config.subreddits)
      ? source.config.subreddits.map(String)
      : ["nvidia", "LocalLLaMA", "MachineLearning"];

    for (const sub of subreddits) {
      const feedUrl = `https://www.reddit.com/r/${encodeURIComponent(sub)}/new/.rss`;
      try {
        const res = await fetchWithRetry(
          feedUrl,
          {
            headers: {
              "User-Agent": `desktop:invest-research-agent:v1.0 (by /u/research_bot)`,
              Accept: "application/atom+xml, application/rss+xml, application/xml",
            },
          },
          { rateLimiter: this.rateLimiter, fetchImpl: ctx.fetchImpl, timeoutMs: 8_000, maxRetries: 0 },
        );
        if (!res.ok) {
          if (!snapshotSubreddits.has(sub.toLowerCase())) {
            errors.push(`Reddit r/${sub} RSS HTTP ${res.status}`);
          }
          continue;
        }
        const xml = await res.text();
        const entries = parseRssOrAtomXml(xml, feedUrl).slice(0, 15);
        for (const entry of entries) {
          if (ctx.since && new Date(entry.publishedAt) < ctx.since) continue;
          const contentHash = computeContentHash("reddit", entry.externalId || entry.url, entry.bodyText);
          if (seenHashes.has(contentHash)) continue;
          seenHashes.add(contentHash);

          rawItems.push({
            sourceId: source.id,
            sourceType: "reddit",
            externalId: entry.externalId,
            contentHash,
            eventClusterId: `reddit:${sub}:${entry.externalId}`,
            title: entry.title,
            author: entry.author ?? null,
            publishedAt: entry.publishedAt,
            url: entry.url,
            bodyText: entry.bodyText,
            locatorPrefix: `reddit:${sub}:${entry.externalId.slice(-12)}`,
            metadata: { subreddit: sub, via: "rss" },
          });
        }
      } catch (err) {
        if (!snapshotSubreddits.has(sub.toLowerCase())) {
          errors.push(`Reddit r/${sub} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    return { rawItems, financialMetrics: [], peopleEvents: [], errors };
  }
}
