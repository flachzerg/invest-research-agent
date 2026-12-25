import { describe, expect, it } from "vitest";
import { parseUtcTimestamp, redactSecrets } from "../src/config.js";
import { rankAndDiversifyEvidence, truncateToolOutputText } from "../src/modules/context-builder/ranker.js";
import { chunkBodyText, matchCompaniesForItem } from "../src/modules/data-engine/ingestion/chunker.js";
import { computeSignalConfidence } from "../src/modules/data-engine/signals/detector.js";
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
  it("caps Tier-4 only signals at 0.45 confidence", () => {
    expect(computeSignalConfidence(4, 3)).toBeLessThanOrEqual(0.45);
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
});
