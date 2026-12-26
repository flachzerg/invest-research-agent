import { describe, expect, it } from "vitest";
import { parseUtcTimestamp, redactSecrets } from "../src/config.js";
import { rankAndDiversifyEvidence, truncateToolOutputText } from "../src/modules/context-builder/ranker.js";
import { chunkBodyText, matchCompaniesForItem } from "../src/modules/data-engine/ingestion/chunker.js";
import { parseArxivAtomXml } from "../src/modules/data-engine/ingestion/adapters/arxiv.js";
import { parseYouTubeAtomXml } from "../src/modules/data-engine/ingestion/adapters/youtube.js";
import {
  computeLexiconSentimentScore,
  computeManagementToneScore,
  computeSignalConfidence,
} from "../src/modules/data-engine/signals/detector.js";
import { parseReportMarkdown } from "../src/modules/verifier/parser.js";
import { groupAtomicMessageUnits, pruneMessagesPreservingToolPairs } from "../src/runtime/pi/windowing.js";

describe("Config & Redaction", () => {
  it("parses date-only strings deterministically in UTC", () => {
    expect(parseUtcTimestamp("2026-05-01", "as_of").toISOString()).toBe("2026-05-01T23:59:59.999Z");
    expect(parseUtcTimestamp("2026-05-01", "since").toISOString()).toBe("2026-05-01T00:00:00.000Z");
    expect(() => parseUtcTimestamp("2026-02-30", "as_of")).toThrow();
    expect(() => parseUtcTimestamp("2026-05-01T12:00:00", "as_of")).toThrow();
  });

  it("redacts API keys and PostgreSQL passwords", () => {
    const out = redactSecrets(
      "failed with sk-abc1234567890 and postgresql://postgres:supersecret@localhost:55432/db",
      ["sk-abc1234567890"],
    );
    expect(out).not.toContain("sk-abc1234567890");
    expect(out).not.toContain("supersecret");
    expect(out).toContain("[REDACTED]");
  });
});

describe("Chunker & Company Matching", () => {
  it("preserves exact [charStart, charEnd) substring offset invariant", () => {
    const body = [
      "First paragraph discusses NVIDIA Blackwell ramp and data center margins.",
      "",
      "Second paragraph quotes management on supply chain constraints and TSMC CoWoS packaging capacity.",
      "",
      "Third paragraph reviews OpenAI inference compute demand.",
    ].join("\n");

    const chunks = chunkBodyText(body, "rss", 110);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const ch of chunks) {
      expect(body.slice(ch.charStart, ch.charEnd)).toBe(ch.quoteText);
    }
  });

  it("matches companies by ticker and aliases", () => {
    const companies = [
      { id: 1, ticker: "NVDA", name: "NVIDIA", aliases: ["Nvidia", "Blackwell"], isPublic: true, sectorTags: [], cik: null },
      { id: 2, ticker: "OPENAI", name: "OpenAI", aliases: ["ChatGPT"], isPublic: false, sectorTags: [], cik: null },
    ];
    const matched = matchCompaniesForItem(
      "Blackwell GPU supply",
      "Blackwell GPU supply expands for ChatGPT training",
      companies,
      new Map(),
    );
    expect(matched.map((c) => c.ticker).sort()).toEqual(["NVDA", "OPENAI"]);
  });
});

describe("Context Ranker & Turn-Safe Windowing", () => {
  it("ranks higher-credibility and fresher evidence above stale community rumors with publisher diversity", () => {
    const cutoff = new Date("2026-06-01T00:00:00Z");
    const items = [
      {
        chunkId: 1, rawItemId: 1, companyId: 1, ticker: "NVDA", sourceId: 1,
        sourceName: "Hacker News", sourceType: "hacker_news", publisherGroup: "hn",
        credibilityTier: 4 as const, roleLabel: "community", title: "Rumor", author: null,
        publishedAt: "2026-05-30T00:00:00Z", url: "https://hn/1", locationRef: "para:1",
        quoteText: "rumor", charStart: 0, charEnd: 5, topicTags: [], rank: 1,
      },
      {
        chunkId: 2, rawItemId: 2, companyId: 1, ticker: "NVDA", sourceId: 2,
        sourceName: "NVIDIA Official Blog", sourceType: "rss", publisherGroup: "nvidia",
        credibilityTier: 1 as const, roleLabel: "official", title: "Release", author: null,
        publishedAt: "2026-05-29T00:00:00Z", url: "https://nvidia/2", locationRef: "para:1",
        quoteText: "official", charStart: 0, charEnd: 8, topicTags: [], rank: 1,
      },
    ];
    const { retained } = rankAndDiversifyEvidence(items, cutoff, { limit: 2 });
    expect(retained[0]!.chunkId).toBe(2);
    expect(retained[0]!.contextScore).toBeGreaterThan(retained[1]!.contextScore);
  });

  it("NEVER splits assistant(toolCall) and toolResult pairs during window pruning", () => {
    const bigPayload = "X".repeat(2500);
    const messages: any[] = [
      { role: "user", content: "Analyze NVDA" },
      { role: "assistant", content: [{ type: "toolCall", id: "tc1", name: "query_financials", arguments: {} }] },
      { role: "toolResult", toolCallId: "tc1", toolName: "query_financials", content: [{ type: "text", text: bigPayload }] },
      { role: "assistant", content: [{ type: "toolCall", id: "tc2", name: "search_evidence", arguments: {} }] },
      { role: "toolResult", toolCallId: "tc2", toolName: "search_evidence", content: [{ type: "text", text: bigPayload }] },
      { role: "assistant", content: [{ type: "text", text: "Final synthesis." }] },
    ];

    const units = groupAtomicMessageUnits(messages);
    expect(units.length).toBe(4);
    expect(units[1]!.length).toBe(2);

    const pruned = pruneMessagesPreservingToolPairs(messages, { maxContextChars: 3200, perToolResultCap: 1200 });
    // Every retained toolResult must immediately follow its assistant toolCall
    for (let i = 0; i < pruned.length; i++) {
      if (pruned[i]!.role === "toolResult") {
        expect(i).toBeGreaterThan(0);
        expect(pruned[i - 1]!.role).toBe("assistant");
      }
    }
    expect(pruned[0]!.role).toBe("user");
    expect(truncateToolOutputText("A".repeat(100), 40)).toMatch(/truncated/i);
  });
});

describe("Signal Confidence & Verifier Parser", () => {
  it("caps Tier-4 only signals at 0.45 confidence even if semantic policy exceeds bounds", () => {
    expect(computeSignalConfidence(4, 3)).toBeLessThanOrEqual(0.45);
    expect(computeSignalConfidence(4, 3, 0.9)).toBeLessThanOrEqual(0.45);
    expect(computeSignalConfidence(4, 3, -0.5)).toBe(0);
    expect(computeSignalConfidence(1, 2)).toBeGreaterThan(0.85);
  });

  it("parses Chinese report sections, citations, abstain clauses, and quotes", () => {
    const md = [
      "## 2. 基本面与财务趋势",
      "- [事实-官方披露] 季度营收达到 $35.1B，同比增长 94% [fin:101]。",
      "- [第三方观点] 行业访谈指出 \"Blackwell demand exceeds supply\" [ev:202]。",
      "- 暂无足够证据证明下一季度产能变化，需进一步验证。",
      "## 幻觉自查统计",
      "- 应跳过此附录段落。",
    ].join("\n");

    const parsed = parseReportMarkdown(md);
    expect(parsed.claims.length).toBe(3);
    expect(parsed.claims[0]!.citations[0]).toMatchObject({ kind: "fin", id: 101 });
    expect(parsed.claims[1]!.citations[0]).toMatchObject({ kind: "ev", id: 202 });
    expect(parsed.claims[2]!.isAbstain).toBe(true);
    expect(parsed.quotes.length).toBe(1);
    expect(parsed.quotes[0]!.quoteText).toBe("Blackwell demand exceeds supply");
  });

  it("scores sentiment and management tone deterministically with negation handling", () => {
    expect(computeLexiconSentimentScore("NVIDIA reports record revenue growth and strong demand")).toBeGreaterThan(0.5);
    expect(computeLexiconSentimentScore("Export restriction causes delay and antitrust investigation risk")).toBeLessThan(-0.5);
    expect(computeLexiconSentimentScore("Demand is not strong and growth is not accelerating")).toBeLessThan(0);

    expect(computeManagementToneScore("Management is confident in scaling robust expansion")).toBeGreaterThan(0.5);
    expect(computeManagementToneScore("We remain cautious given macroeconomic headwinds and supply constraints")).toBeLessThan(-0.5);
  });

  it("parses YouTube and arXiv Atom feeds into normalized structures", () => {
    const ytXml = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
        <entry>
          <yt:videoId>abc123XYZ</yt:videoId>
          <title>NVIDIA GTC Keynote</title>
          <author><name>NVIDIA</name></author>
          <published>2026-03-01T16:00:00Z</published>
          <updated>2026-04-01T16:00:00Z</updated>
          <link rel="alternate" href="https://www.youtube.com/watch?v=abc123XYZ"/>
          <media:group><media:description>Updated April description with new Blackwell Ultra benchmarks.</media:description></media:group>
        </entry>
      </feed>`;
    const vids = parseYouTubeAtomXml(ytXml);
    expect(vids).toHaveLength(1);
    expect(vids[0]).toMatchObject({
      videoId: "abc123XYZ",
      title: "NVIDIA GTC Keynote",
      author: "NVIDIA",
      firstPublishedAt: "2026-03-01T16:00:00.000Z",
      updatedAt: "2026-04-01T16:00:00.000Z",
      publishedAt: "2026-04-01T16:00:00.000Z",
    });

    const arxivXml = `<?xml version="1.0" encoding="UTF-8"?>
      <feed>
        <entry>
          <id>http://arxiv.org/abs/2603.12345v2</id>
          <published>2026-03-01T00:00:00Z</published>
          <updated>2026-04-01T00:00:00Z</updated>
          <title>Efficient Inference on Blackwell GPUs</title>
          <summary>Revised v2 adds new benchmark results disclosed in April.</summary>
          <author><name>Alice Researcher</name></author>
          <category term="cs.AI"/>
        </entry>
      </feed>`;
    const papers = parseArxivAtomXml(arxivXml);
    expect(papers).toHaveLength(1);
    expect(papers[0]).toMatchObject({
      paperId: "2603.12345v2",
      authors: ["Alice Researcher"],
      categories: ["cs.AI"],
      firstPublishedAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-04-01T00:00:00.000Z",
      publishedAt: "2026-04-01T00:00:00.000Z",
    });
  });
});
