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

export interface TwitterSnapshotItem {
  externalId: string;
  author: string;
  title?: string;
  publishedAt: string;
  url: string;
  bodyText: string;
  companyTickersHint?: string[];
  isOfficialExecutive?: boolean;
  officialTickers?: string[];
  likes?: number;
  retweets?: number;
}

interface TwitterSnapshotFile {
  items?: TwitterSnapshotItem[];
}

export class TwitterXAdapter implements SourceAdapter {
  readonly sourceType = "twitter_x";
  readonly name = "Twitter/X Public Snapshots";
  private readonly rateLimiter = new HostRateLimiter(300);

  constructor(
    private readonly snapshotPath = path.resolve(process.cwd(), "data", "snapshots", "twitter-x.json"),
  ) {}

  async fetch(ctx: AdapterFetchContext): Promise<AdapterFetchResult> {
    const source = ctx.sources.find((s) => s.sourceType === "twitter_x" && s.enabled);
    if (!source) return { rawItems: [], financialMetrics: [], peopleEvents: [], errors: [] };

    const targetTickers = new Set(ctx.companies.map((c) => c.ticker));
    const rawItems: NormalizedRawItem[] = [];
    const seenHashes = new Set<string>();
    const errors: string[] = [];

    const hasSnapshotFile = existsSync(this.snapshotPath);
    // 1. Read verified public Twitter/X snapshots collected via opencli / Playwright
    if (hasSnapshotFile) {
      try {
        const parsed = JSON.parse(await readFile(this.snapshotPath, "utf-8")) as TwitterSnapshotFile;
        for (const item of parsed.items ?? []) {
          if (!item.externalId || !item.bodyText || !item.url) continue;
          const publishedAt = Number.isNaN(Date.parse(item.publishedAt))
            ? new Date().toISOString()
            : new Date(item.publishedAt).toISOString();
          if (ctx.since && new Date(publishedAt) < ctx.since) continue;

          const hints = (item.companyTickersHint ?? []).map((t) => t.toUpperCase());
          if (hints.length > 0 && !hints.some((t) => targetTickers.has(t))) continue;

          const bodyText = stripHtmlToText(item.bodyText);
          const title = item.title?.trim() || `${item.author}: ${bodyText.slice(0, 90)}`;
          const contentHash = computeContentHash("twitter_x", item.externalId, bodyText);
          if (seenHashes.has(contentHash)) continue;
          seenHashes.add(contentHash);

          const isOfficialExecutive = item.isOfficialExecutive === true;
          // Official attribution requires explicit officialTickers; never infer from multi-company companyTickersHint.
          const officialTickers =
            isOfficialExecutive && Array.isArray(item.officialTickers)
              ? item.officialTickers.map((t) => t.toUpperCase())
              : [];
          rawItems.push({
            sourceId: source.id,
            sourceType: "twitter_x",
            externalId: item.externalId,
            contentHash,
            eventClusterId: `x:${item.externalId}`,
            title,
            author: item.author,
            publishedAt,
            url: item.url,
            bodyText,
            locatorPrefix: `x:${item.externalId}`,
            companyTickersHint: hints,
            metadata: {
              likes: item.likes ?? 0,
              retweets: item.retweets ?? 0,
              isOfficialExecutive,
              officialTickers,
              via: "snapshot",
            },
          });
        }
      } catch (err) {
        errors.push(`Twitter/X snapshot parse failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 2. Optional configured RSS/syndication mirror URLs
    const feeds = Array.isArray(source.config.feeds)
      ? (source.config.feeds as Array<{
          url: string;
          handle?: string;
          tickers?: string[];
          isOfficialExecutive?: boolean;
          officialTickers?: string[];
        }>)
      : [];
    for (const feed of feeds) {
      if (!feed.url) continue;
      const hints = (feed.tickers ?? []).map((t) => t.toUpperCase());
      if (hints.length > 0 && !hints.some((t) => targetTickers.has(t))) continue;
      const isOfficialExecutive = feed.isOfficialExecutive === true;
      // Official attribution requires explicit officialTickers; never infer from multi-company tickers hint.
      const officialTickers =
        isOfficialExecutive && Array.isArray(feed.officialTickers)
          ? feed.officialTickers.map((t) => t.toUpperCase())
          : [];
      try {
        const res = await fetchWithRetry(
          feed.url,
          { headers: { "User-Agent": ctx.secUserAgent } },
          { rateLimiter: this.rateLimiter, fetchImpl: ctx.fetchImpl, timeoutMs: 8_000, maxRetries: 0 },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const xml = await res.text();
        for (const entry of parseRssOrAtomXml(xml, feed.url).slice(0, 15)) {
          if (ctx.since && new Date(entry.publishedAt) < ctx.since) continue;
          const contentHash = computeContentHash("twitter_x", entry.externalId || entry.url, entry.bodyText);
          if (seenHashes.has(contentHash)) continue;
          seenHashes.add(contentHash);
          rawItems.push({
            sourceId: source.id,
            sourceType: "twitter_x",
            externalId: entry.externalId,
            contentHash,
            eventClusterId: `x:${entry.externalId}`,
            title: entry.title,
            author: entry.author ?? feed.handle ?? "X Public",
            publishedAt: entry.publishedAt,
            url: entry.url,
            bodyText: entry.bodyText,
            locatorPrefix: `x:${entry.externalId.slice(-16)}`,
            companyTickersHint: hints,
            metadata: {
              isOfficialExecutive,
              officialTickers,
              via: "rss_mirror",
            },
          });
        }
      } catch (err) {
        errors.push(`Twitter/X feed failed (${feed.handle ?? feed.url}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (!hasSnapshotFile && feeds.length === 0) {
      errors.push(
        `Twitter/X has no configured feeds and no local snapshot at ${this.snapshotPath}; provide public RSS/mirror feeds or collect a public snapshot via opencli/Playwright.`,
      );
    }

    return { rawItems, financialMetrics: [], peopleEvents: [], errors };
  }
}
