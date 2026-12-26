import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { computeContentHash, stripHtmlToText } from "../chunker.js";
import { fetchWithRetry, HostRateLimiter } from "../http.js";
import type {
  AdapterFetchContext,
  AdapterFetchResult,
  NormalizedRawItem,
  SourceAdapter,
} from "../types.js";

interface YouTubeChannelConfig {
  name: string;
  channelId: string;
  tickers?: string[];
}

interface YouTubeTranscriptSnapshot {
  transcripts?: Record<string, string>;
}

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
    if (typeof rec["@_href"] === "string") return rec["@_href"];
  }
  return "";
}

export interface ParsedYouTubeVideo {
  videoId: string;
  title: string;
  author: string;
  publishedAt: string;
  url: string;
  description: string;
}

export function parseYouTubeAtomXml(xml: string): ParsedYouTubeVideo[] {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    trimValues: true,
    parseTagValue: false,
  });
  const parsed = parser.parse(xml) as { feed?: { entry?: unknown } };
  const videos: ParsedYouTubeVideo[] = [];

  for (const raw of asArray(parsed.feed?.entry)) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const videoId = textOf(entry["yt:videoId"]) || textOf(entry.id).replace(/^yt:video:/, "");
    const title = stripHtmlToText(textOf(entry.title));
    if (!videoId || !title) continue;

    const authorObj = entry.author as Record<string, unknown> | undefined;
    const author = stripHtmlToText(textOf(authorObj?.name ?? entry.author)) || "YouTube Channel";
    const pubRaw = textOf(entry.published) || textOf(entry.updated);
    const pubDate = pubRaw ? new Date(pubRaw) : new Date();
    const publishedAt = Number.isNaN(pubDate.getTime()) ? new Date().toISOString() : pubDate.toISOString();

    const linkField = asArray(entry.link).find(
      (l) => typeof l === "object" && l !== null && typeof (l as Record<string, unknown>)["@_href"] === "string",
    ) as Record<string, unknown> | undefined;
    const url =
      (linkField && typeof linkField["@_href"] === "string" ? linkField["@_href"] : "") ||
      `https://www.youtube.com/watch?v=${videoId}`;

    const mediaGroup = entry["media:group"] as Record<string, unknown> | undefined;
    const description = stripHtmlToText(textOf(mediaGroup?.["media:description"]) || textOf(entry.summary));

    videos.push({ videoId, title, author, publishedAt, url, description });
  }

  return videos;
}

async function loadTranscriptSnapshot(snapshotPath: string): Promise<Record<string, string>> {
  if (!existsSync(snapshotPath)) return {};
  try {
    const raw = await readFile(snapshotPath, "utf-8");
    const parsed = JSON.parse(raw) as YouTubeTranscriptSnapshot;
    return parsed.transcripts && typeof parsed.transcripts === "object" ? parsed.transcripts : {};
  } catch {
    return {};
  }
}

export class YouTubeAdapter implements SourceAdapter {
  readonly sourceType = "youtube";
  readonly name = "YouTube Official & Tech Channels";
  private readonly rateLimiter = new HostRateLimiter(200);

  constructor(
    private readonly transcriptSnapshotPath = path.resolve(
      process.cwd(),
      "data",
      "snapshots",
      "youtube-transcripts.json",
    ),
  ) {}

  async fetch(ctx: AdapterFetchContext): Promise<AdapterFetchResult> {
    const source = ctx.sources.find((s) => s.sourceType === "youtube" && s.enabled);
    if (!source) return { rawItems: [], financialMetrics: [], peopleEvents: [], errors: [] };

    const targetTickers = new Set(ctx.companies.map((c) => c.ticker));
    const channels = Array.isArray(source.config.channels)
      ? (source.config.channels as YouTubeChannelConfig[])
      : [];
    const transcripts = await loadTranscriptSnapshot(this.transcriptSnapshotPath);

    const rawItems: NormalizedRawItem[] = [];
    const errors: string[] = [];

    for (const ch of channels) {
      if (!ch.channelId) continue;
      const chTickers = (ch.tickers ?? []).map((t) => t.toUpperCase());
      if (chTickers.length > 0 && !chTickers.some((t) => targetTickers.has(t))) continue;

      const feedUrl = `${source.url}?channel_id=${encodeURIComponent(ch.channelId)}`;
      try {
        const res = await fetchWithRetry(
          feedUrl,
          { headers: { "User-Agent": ctx.secUserAgent, Accept: "application/atom+xml, application/xml, text/xml" } },
          { rateLimiter: this.rateLimiter, fetchImpl: ctx.fetchImpl, timeoutMs: 10_000, maxRetries: 1 },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status} fetching YouTube feed ${ch.name}`);
        const xml = await res.text();
        const videos = parseYouTubeAtomXml(xml).slice(0, 12);

        for (const v of videos) {
          if (ctx.since && new Date(v.publishedAt) < ctx.since) continue;
          const transcript = transcripts[v.videoId]?.trim() ?? "";
          const bodyParts = [
            v.title,
            v.description,
            transcript ? `Transcript excerpt:\n${transcript.slice(0, 8000)}` : "",
          ].filter(Boolean);
          const bodyText = bodyParts.join("\n\n");
          const contentHash = computeContentHash("youtube", v.videoId, bodyText);

          rawItems.push({
            sourceId: source.id,
            sourceType: "youtube",
            externalId: v.videoId,
            contentHash,
            eventClusterId: `yt:${v.videoId}`,
            title: v.title,
            author: v.author || ch.name,
            publishedAt: v.publishedAt,
            url: v.url,
            bodyText,
            locatorPrefix: `yt:${v.videoId}`,
            companyTickersHint: chTickers,
            metadata: { channelName: ch.name, channelId: ch.channelId, hasTranscript: Boolean(transcript) },
          });
        }
      } catch (err) {
        errors.push(`YouTube channel failed (${ch.name}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return { rawItems, financialMetrics: [], peopleEvents: [], errors };
  }
}
