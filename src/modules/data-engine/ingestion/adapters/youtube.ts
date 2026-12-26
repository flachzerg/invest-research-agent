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
  official?: boolean;
}

export interface YouTubeTranscriptRecord {
  text: string;
  availableAt?: string;
}

interface YouTubeTranscriptSnapshot {
  capturedAt?: string;
  transcripts?: Record<string, string | YouTubeTranscriptRecord>;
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

async function loadTranscriptSnapshot(snapshotPath: string): Promise<{
  capturedAt: string | null;
  transcripts: Record<string, YouTubeTranscriptRecord>;
  error: string | null;
}> {
  if (!existsSync(snapshotPath)) return { capturedAt: null, transcripts: {}, error: null };
  try {
    const raw = await readFile(snapshotPath, "utf-8");
    const parsed = JSON.parse(raw) as YouTubeTranscriptSnapshot;
    const capturedAt =
      parsed.capturedAt && !Number.isNaN(Date.parse(parsed.capturedAt))
        ? new Date(parsed.capturedAt).toISOString()
        : null;
    const out: Record<string, YouTubeTranscriptRecord> = {};
    if (parsed.transcripts && typeof parsed.transcripts === "object") {
      for (const [vid, val] of Object.entries(parsed.transcripts)) {
        if (typeof val === "string") {
          out[vid] = { text: val, availableAt: capturedAt ?? undefined };
        } else if (val && typeof val === "object" && typeof val.text === "string") {
          const avail =
            val.availableAt && !Number.isNaN(Date.parse(val.availableAt))
              ? new Date(val.availableAt).toISOString()
              : (capturedAt ?? undefined);
          out[vid] = { text: val.text, availableAt: avail };
        }
      }
    }
    return { capturedAt, transcripts: out, error: null };
  } catch (err) {
    return {
      capturedAt: null,
      transcripts: {},
      error: `YouTube transcript snapshot parse failed (${snapshotPath}): ${err instanceof Error ? err.message : String(err)}`,
    };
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
    const loadedSnap = await loadTranscriptSnapshot(this.transcriptSnapshotPath);
    const transcripts = loadedSnap.transcripts;

    const rawItems: NormalizedRawItem[] = [];
    const errors: string[] = [];
    if (loadedSnap.error) errors.push(loadedSnap.error);

    for (const ch of channels) {
      if (!ch.channelId) continue;
      const chTickers = (ch.tickers ?? []).map((t) => t.toUpperCase());
      if (chTickers.length > 0 && !chTickers.some((t) => targetTickers.has(t))) continue;
      const isOfficialChannel = typeof ch.official === "boolean" ? ch.official : chTickers.length === 1;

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
          const transcriptRec = transcripts[v.videoId];
          const transcript = transcriptRec?.text?.trim() ?? "";
          // Prevent backdating post-published transcripts onto the video's original upload timestamp:
          // when a transcript is attached, effective availability is max(video.publishedAt, transcriptAvailableAt).
          const transcriptAvailableAt = transcript
            ? (transcriptRec?.availableAt ?? new Date().toISOString())
            : null;
          const videoPubMs = Date.parse(v.publishedAt);
          const availMs = transcriptAvailableAt ? Date.parse(transcriptAvailableAt) : Number.NaN;
          const effectivePublishedAt =
            Number.isFinite(availMs) && (!Number.isFinite(videoPubMs) || availMs > videoPubMs)
              ? new Date(availMs).toISOString()
              : v.publishedAt;

          if (ctx.since && new Date(effectivePublishedAt) < ctx.since) continue;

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
            publishedAt: effectivePublishedAt,
            url: v.url,
            bodyText,
            locatorPrefix: `yt:${v.videoId}`,
            companyTickersHint: chTickers,
            metadata: {
              channelName: ch.name,
              channelId: ch.channelId,
              isOfficialChannel,
              hasTranscript: Boolean(transcript),
              videoPublishedAt: v.publishedAt,
              transcriptAvailableAt,
            },
          });
        }
      } catch (err) {
        errors.push(`YouTube channel failed (${ch.name}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return { rawItems, financialMetrics: [], peopleEvents: [], errors };
  }
}
