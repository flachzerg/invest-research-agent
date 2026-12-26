import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { RedditAdapter } from "../src/modules/data-engine/ingestion/adapters/reddit.js";
import { SecEdgarAdapter } from "../src/modules/data-engine/ingestion/adapters/sec-edgar.js";
import { TwitterXAdapter } from "../src/modules/data-engine/ingestion/adapters/twitter-x.js";
import { runIngestion } from "../src/modules/data-engine/ingestion/runner.js";
import { detectSignals } from "../src/modules/data-engine/signals/detector.js";
import { runMigrations } from "../src/modules/data-engine/storage/migrate.js";

const SCHEMA = `test_sig_adap_${Date.now()}`;
const cfg = loadConfig();

describe("Multi-Source Adapters & 4-Type Signal Engine", () => {
  const adminPool = new Pool({ connectionString: cfg.databaseUrl });
  const pool = new Pool({
    connectionString: cfg.databaseUrl,
    options: `-c search_path=${SCHEMA},public`,
  });
  let tmpDir = "";

  beforeAll(async () => {
    await adminPool.query(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA}"`);
    await runMigrations(pool);
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "invest-snap-"));
  });

  afterAll(async () => {
    await pool.end();
    await adminPool.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await adminPool.end();
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  });

  it("ingests verified snapshots for SEC, Twitter/X, and Reddit and triggers sentiment_shift + management_tone_shift", async () => {
    const secSnap = path.join(tmpDir, "sec.json");
    const xSnap = path.join(tmpDir, "x.json");
    const redditSnap = path.join(tmpDir, "reddit.json");

    await writeFile(
      secSnap,
      JSON.stringify({
        filings: [
          {
            ticker: "NVDA",
            form: "10-Q",
            accessionNo: "0001045810-26-000101",
            filedDate: "2026-04-05",
            acceptedAt: "2026-04-05T20:00:00.000Z",
            url: "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000101/index.htm",
            summaryText: "NVIDIA Q1 filing highlights robust confident expansion and unprecedented record demand across data centers.",
          },
          {
            ticker: "NVDA",
            form: "8-K",
            accessionNo: "0001045810-26-000102",
            filedDate: "2026-04-12",
            acceptedAt: "2026-04-12T20:00:00.000Z",
            url: "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000102/index.htm",
            summaryText: "NVIDIA update emphasizes accelerating scaling momentum and strong committed investment.",
          },
          {
            ticker: "NVDA",
            form: "10-Q",
            accessionNo: "0001045810-26-000201",
            filedDate: "2026-06-05",
            acceptedAt: "2026-06-05T20:00:00.000Z",
            url: "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000201/index.htm",
            summaryText: "NVIDIA management remains cautious amid macroeconomic headwinds, regulatory compliance restrictions, and supply constraints.",
          },
          {
            ticker: "NVDA",
            form: "8-K",
            accessionNo: "0001045810-26-000202",
            filedDate: "2026-06-15",
            acceptedAt: "2026-06-15T20:00:00.000Z",
            url: "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000202/index.htm",
            summaryText: "NVIDIA notes cautious outlook due to export restriction volatility, cost pressure, and bottleneck uncertainty.",
          },
        ],
        metrics: [
          {
            companyTicker: "NVDA",
            metricName: "revenue",
            periodType: "QTD",
            fiscalPeriod: "2027-Q1",
            periodStart: "2026-01-27",
            periodEnd: "2026-04-27",
            filedDate: "2026-06-05",
            acceptedAt: "2026-06-05T20:00:00.000Z",
            disclosedAt: "2026-06-05T20:00:00.000Z",
            value: 44062000000,
            unit: "USD",
            xbrlTag: "us-gaap:Revenues",
            frame: "CY2026Q1",
            filingType: "10-Q",
            accessionNo: "0001045810-26-000201",
            isAmended: false,
            sourceUrl: "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000201/index.htm",
          },
        ],
      }),
    );

    await writeFile(
      xSnap,
      JSON.stringify({
        items: [
          {
            externalId: "x-base-1",
            author: "@nvidia",
            publishedAt: "2026-05-15T12:00:00Z",
            url: "https://x.com/nvidia/status/1",
            bodyText: "NVIDIA achieves record breakthrough growth with strong adoption and accelerating demand.",
            companyTickersHint: ["NVDA"],
          },
          {
            externalId: "x-base-2",
            author: "@nvidia",
            publishedAt: "2026-05-20T12:00:00Z",
            url: "https://x.com/nvidia/status/2",
            bodyText: "NVIDIA launches strong milestone innovation partnership with improved efficiency.",
            companyTickersHint: ["NVDA"],
          },
        ],
      }),
    );

    await writeFile(
      redditSnap,
      JSON.stringify({
        items: [
          {
            externalId: "rd-1",
            subreddit: "nvidia",
            author: "user1",
            title: "NVIDIA export restriction delay concern",
            publishedAt: "2026-06-12T10:00:00Z",
            url: "https://www.reddit.com/r/nvidia/comments/rd1",
            bodyText: "NVIDIA faces delay, export restriction, and shortage bottleneck concerns.",
            companyTickersHint: ["NVDA"],
          },
          {
            externalId: "rd-2",
            subreddit: "nvidia",
            author: "user2",
            title: "Antitrust investigation warning for NVIDIA",
            publishedAt: "2026-06-14T10:00:00Z",
            url: "https://www.reddit.com/r/nvidia/comments/rd2",
            bodyText: "Antitrust probe and regulatory warning weigh on NVIDIA sentiment.",
            companyTickersHint: ["NVDA"],
          },
          {
            externalId: "rd-3",
            subreddit: "nvidia",
            author: "user3",
            title: "NVIDIA supply bottleneck and weakness risk",
            publishedAt: "2026-06-16T10:00:00Z",
            url: "https://www.reddit.com/r/nvidia/comments/rd3",
            bodyText: "Developers report vulnerability bug, slowdown headwind, and supply shortage risk.",
            companyTickersHint: ["NVDA"],
          },
        ],
      }),
    );

    const failingFetch = (async () => {
      throw new Error("Simulated offline network");
    }) as unknown as typeof fetch;

    const summary = await runIngestion(pool, {
      tickers: ["NVDA"],
      adapters: [
        new SecEdgarAdapter(secSnap),
        new TwitterXAdapter(xSnap),
        new RedditAdapter(redditSnap),
      ],
      fetchImpl: failingFetch,
    });

    expect(summary.status).toBe("success");
    expect(summary.itemsInserted).toBe(9);
    expect(summary.financialMetricsUpserted).toBe(1);

    // Re-running must be idempotent (0 new inserts)
    const rerun = await runIngestion(pool, {
      tickers: ["NVDA"],
      adapters: [
        new SecEdgarAdapter(secSnap),
        new TwitterXAdapter(xSnap),
        new RedditAdapter(redditSnap),
      ],
      fetchImpl: failingFetch,
    });
    expect(rerun.itemsInserted).toBe(0);
    expect(rerun.itemsDeduped).toBe(9);

    const signals = await detectSignals(pool, {
      ticker: "NVDA",
      asOfDate: new Date("2026-06-18T23:59:59Z"),
    });
    const types = new Set(signals.map((s) => s.signalType));
    expect(types.has("sentiment_shift")).toBe(true);
    expect(types.has("management_tone_shift")).toBe(true);

    const toneSignal = signals.find((s) => s.signalType === "management_tone_shift")!;
    expect(toneSignal.bestCredibilityTier).toBeLessThanOrEqual(2);
    expect((toneSignal.metadata as { delta: number }).delta).toBeLessThan(0);

    const sentSignal = signals.find((s) => s.signalType === "sentiment_shift")!;
    expect((sentSignal.metadata as { delta: number }).delta).toBeLessThan(0);
  });
});
