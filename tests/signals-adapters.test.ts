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

    // Reddit snapshot covers r/nvidia while r/LocalLLaMA & r/MachineLearning live RSS fail -> partial_success
    expect(summary.status).toBe("partial_success");
    expect(summary.errors.some((e) => e.includes("r/LocalLLaMA"))).toBe(true);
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

  it("maintains SEC snapshot -> live -> snapshot idempotency across all tables", async () => {
    const snapFile = path.join(tmpDir, "sec-idemp.json");
    const accn = "0001326801-26-000777";
    await writeFile(
      snapFile,
      JSON.stringify({
        filings: [
          {
            ticker: "META",
            form: "8-K",
            accessionNo: accn,
            filedDate: "2026-05-10",
            acceptedAt: "2026-05-10T20:00:00.000Z",
            items: "5.02",
            url: `https://www.sec.gov/Archives/edgar/data/1326801/${accn.replace(/-/g, "")}/meta-8k.htm`,
            summaryText: "META snapshot summary for Form 8-K Item 5.02.",
          },
        ],
        peopleEvents: [
          {
            companyTicker: "META",
            personName: "META Form 8-K Item 5.02 Disclosure (2026-05-10)",
            role: "Executive / Director",
            changeType: "executive_disclosure_8k_502",
            eventDate: "2026-05-10",
            disclosedAt: "2026-05-10T20:00:00.000Z",
            evidenceTier: 1,
            status: "confirmed",
            summary: "META disclosed officer change under Item 5.02.",
            sourceUrl: `https://www.sec.gov/Archives/edgar/data/1326801/${accn.replace(/-/g, "")}/meta-8k.htm`,
          },
        ],
      }),
    );

    const offlineFetch = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;

    const liveFetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes("/submissions/")) {
        return new Response(
          JSON.stringify({
            filings: {
              recent: {
                accessionNumber: [accn],
                filingDate: ["2026-05-10"],
                acceptanceDateTime: ["2026-05-10T20:00:00.000Z"],
                form: ["8-K"],
                primaryDocument: ["meta-8k.htm"],
                primaryDocDescription: ["Form 8-K Current Report"],
                items: [["5.02"]],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ facts: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const adapter = new SecEdgarAdapter(snapFile);
    await runIngestion(pool, { tickers: ["META"], adapters: [adapter], fetchImpl: offlineFetch });
    const countRows = async () => {
      const r = await pool.query<{ raw: string; ch: string; pe: string }>(
        `SELECT
           (SELECT count(*)::text FROM raw_items WHERE external_id = $1) AS raw,
           (SELECT count(*)::text FROM evidence_chunks ec JOIN raw_items r ON r.id = ec.raw_item_id WHERE r.external_id = $1) AS ch,
           (SELECT count(*)::text FROM people_timeline WHERE person_name = 'META Form 8-K Item 5.02 Disclosure (2026-05-10)') AS pe`,
        [accn],
      );
      return { raw: Number(r.rows[0]!.raw), ch: Number(r.rows[0]!.ch), pe: Number(r.rows[0]!.pe) };
    };
    const afterSnap = await countRows();
    expect(afterSnap).toEqual({ raw: 1, ch: 1, pe: 1 });

    // Switch to live -> same accession must dedup cleanly
    const liveRun = await runIngestion(pool, { tickers: ["META"], adapters: [adapter], fetchImpl: liveFetch });
    expect(liveRun.itemsInserted).toBe(0);
    expect(await countRows()).toEqual(afterSnap);

    // Switch back to snapshot -> still identical
    const snapAgain = await runIngestion(pool, { tickers: ["META"], adapters: [adapter], fetchImpl: offlineFetch });
    expect(snapAgain.itemsInserted).toBe(0);
    expect(await countRows()).toEqual(afterSnap);
  });

  it("excludes third-party arXiv/podcast from management_tone_shift and scores multi-paragraph body text", async () => {
    const arxivSrc = await pool.query<{ id: string }>("SELECT id FROM sources WHERE source_type = 'arxiv' LIMIT 1");
    const blogSrc = await pool.query<{ id: string }>(
      "SELECT id FROM sources WHERE source_type = 'rss' AND name = 'Google DeepMind Blog' LIMIT 1",
    );
    const googl = await pool.query<{ id: string }>("SELECT id FROM companies WHERE ticker = 'GOOGL'");
    const tsm = await pool.query<{ id: string }>("SELECT id FROM companies WHERE ticker = 'TSM'");
    const arxivId = Number(arxivSrc.rows[0]!.id);
    const blogId = Number(blogSrc.rows[0]!.id);
    const googlId = Number(googl.rows[0]!.id);
    const tsmId = Number(tsm.rows[0]!.id);

    // Pure arXiv papers for TSM with extreme tone words MUST NOT emit management_tone_shift
    for (const [idx, ts, body] of [
      [1, "2026-04-05T10:00:00Z", "Paper 1\n\nTSMC CoWoS scaling robust expansion breakthrough record momentum."],
      [2, "2026-04-10T10:00:00Z", "Paper 2\n\nTSMC confident scaling accelerating strong expansion."],
      [3, "2026-06-05T10:00:00Z", "Paper 3\n\nTSMC cautious constraints bottleneck headwind risk volatility."],
      [4, "2026-06-10T10:00:00Z", "Paper 4\n\nTSMC regulatory restriction cost pressure cautious slowdown."],
    ] as const) {
      const r = await pool.query<{ id: string }>(
        `INSERT INTO raw_items (source_id, external_id, content_hash, url, title, published_at, body_text)
         VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7) RETURNING id`,
        [arxivId, `tsm-arx-${idx}`, `tsm-arx-hash-${idx}`, `https://arxiv.org/abs/2606.0000${idx}`, `Paper ${idx}`, ts, body],
      );
      await pool.query(
        `INSERT INTO evidence_chunks (raw_item_id, company_id, location_ref, char_start, char_end, quote_text)
         VALUES ($1, $2, 'p1', 0, 7, $3), ($1, $2, 'p2', 9, $4, $5)`,
        [Number(r.rows[0]!.id), tsmId, `Paper ${idx}`, body.length, body.slice(9)],
      );
    }
    const tsmSignals = await detectSignals(pool, { ticker: "TSM", asOfDate: new Date("2026-06-15T23:59:59Z") });
    expect(tsmSignals.some((s) => s.signalType === "management_tone_shift")).toBe(false);

    // Neutral titles with strong body paragraphs on official blog MUST trigger management_tone_shift and cite body chunk p2
    const bodyChunkIds: number[] = [];
    for (const [idx, ts, p2] of [
      [1, "2026-04-05T10:00:00Z", "Google management is confident in scaling robust expansion and strong record momentum."],
      [2, "2026-04-12T10:00:00Z", "DeepMind highlights accelerating breakthrough investment and expanding capacity."],
      [3, "2026-06-05T10:00:00Z", "Google notes cautious outlook amid macroeconomic headwinds, constraints, and regulatory risk."],
      [4, "2026-06-12T10:00:00Z", "Google remains cautious given supply bottleneck, volatility, and cost pressure."],
    ] as const) {
      const fullBody = `Quarterly Update\n\n${p2}`;
      const r = await pool.query<{ id: string }>(
        `INSERT INTO raw_items (source_id, external_id, content_hash, url, title, published_at, body_text)
         VALUES ($1, $2, $3, $4, 'Quarterly Update', $5::timestamptz, $6) RETURNING id`,
        [blogId, `goog-mp-${idx}`, `goog-mp-hash-${idx}`, `https://deepmind.google/blog/mp-${idx}`, ts, fullBody],
      );
      const rid = Number(r.rows[0]!.id);
      await pool.query(
        `INSERT INTO evidence_chunks (raw_item_id, company_id, location_ref, char_start, char_end, quote_text)
         VALUES ($1, $2, 'p1', 0, 16, 'Quarterly Update')`,
        [rid, googlId],
      );
      const p2Res = await pool.query<{ id: string }>(
        `INSERT INTO evidence_chunks (raw_item_id, company_id, location_ref, char_start, char_end, quote_text)
         VALUES ($1, $2, 'p2', 18, $3, $4) RETURNING id`,
        [rid, googlId, fullBody.length, p2],
      );
      bodyChunkIds.push(Number(p2Res.rows[0]!.id));
    }

    const googlSignals = await detectSignals(pool, { ticker: "GOOGL", asOfDate: new Date("2026-06-15T23:59:59Z") });
    const tone = googlSignals.find((s) => s.signalType === "management_tone_shift");
    expect(tone).toBeDefined();
    expect(tone!.evidenceRefs.some((ref) => ref.locationRef === "p2" && bodyChunkIds.includes(ref.chunkId!))).toBe(true);
  });

  it("creates evidence_chunks for a second company on deduped cross-company raw_items and enforces YouTube transcript timestamps", async () => {
    const { YouTubeAdapter } = await import("../src/modules/data-engine/ingestion/adapters/youtube.js");
    const ytSnap = path.join(tmpDir, "yt-transcripts.json");
    await writeFile(
      ytSnap,
      JSON.stringify({
        transcripts: {
          vid_joint_1: {
            text: "NVIDIA and Microsoft jointly deploy Blackwell clusters on Azure.",
            availableAt: "2026-04-01T12:00:00.000Z",
          },
        },
      }),
    );

    const ytAtom = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
        <entry>
          <yt:videoId>vid_joint_1</yt:videoId>
          <title>Joint AI Summit</title>
          <author><name>Dwarkesh Patel</name></author>
          <published>2026-03-01T10:00:00Z</published>
          <link rel="alternate" href="https://www.youtube.com/watch?v=vid_joint_1"/>
          <media:group><media:description>NVIDIA and Microsoft keynote.</media:description></media:group>
        </entry>
      </feed>`;

    const ytFetch = (async () =>
      new Response(ytAtom, { status: 200, headers: { "content-type": "application/atom+xml" } })) as unknown as typeof fetch;

    const ytAdapter = new YouTubeAdapter(ytSnap);
    // Run 1: target NVDA only
    const r1 = await runIngestion(pool, { tickers: ["NVDA"], adapters: [ytAdapter], fetchImpl: ytFetch });
    expect(r1.itemsInserted).toBe(1);

    // Verify published_at reflects transcript availableAt (2026-04-01), NOT backdated to 2026-03-01
    const rawRow = await pool.query<{ published_at: string }>(
      "SELECT published_at::text FROM raw_items WHERE external_id = 'vid_joint_1'",
    );
    expect(new Date(rawRow.rows[0]!.published_at).toISOString()).toBe("2026-04-01T12:00:00.000Z");

    // Run 2: target MSFT only -> raw_item dedups, but MSFT MUST receive its own evidence_chunks
    const r2 = await runIngestion(pool, { tickers: ["MSFT"], adapters: [ytAdapter], fetchImpl: ytFetch });
    expect(r2.itemsInserted).toBe(0);
    expect(r2.itemsDeduped).toBeGreaterThanOrEqual(1);
    const msftChunks = await pool.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM evidence_chunks ec
       JOIN raw_items r ON r.id = ec.raw_item_id
       JOIN companies c ON c.id = ec.company_id
       WHERE r.external_id = 'vid_joint_1' AND c.ticker = 'MSFT'`,
    );
    expect(Number(msftChunks.rows[0]!.c)).toBeGreaterThan(0);

    // Twitter/X without snapshot or feeds reports an explicit diagnostic error (no silent empty success)
    const missingX = new TwitterXAdapter(path.join(tmpDir, "nonexistent-x.json"));
    const xRun = await runIngestion(pool, { tickers: ["NVDA"], adapters: [missingX], fetchImpl: ytFetch });
    expect(xRun.errors.some((e) => e.includes("no configured feeds and no local snapshot"))).toBe(true);
  });

  it("protects official SEC XBRL metrics from Yahoo snapshot overwrite and deduplicates named vs placeholder 8-K 5.02 and legacy SEC hashes", async () => {
    const { queryFinancialTrends } = await import("../src/modules/data-engine/storage/queries.js");
    const snapFile = path.join(tmpDir, "sec-priority.json");
    const accnNamed = "0001045810-26-000888";
    const accnLegacy = "0001045810-26-000889";
    const accnFin = "0001045810-26-000052";

    // Seed a legacy main-style body-hashed SEC raw_item to verify upgrade dedup
    const secSrc = await pool.query<{ id: string }>("SELECT id FROM sources WHERE source_type = 'sec_edgar' LIMIT 1");
    const secSrcId = Number(secSrc.rows[0]!.id);
    await pool.query(
      `INSERT INTO raw_items (source_id, external_id, content_hash, event_cluster_id, title, author, published_at, url, body_text)
       VALUES ($1, $2, 'legacy-main-body-hash-889', $3, 'NVDA SEC 8-K filed 2026-02-01', 'NVIDIA Corporation',
               '2026-02-01T21:00:00Z'::timestamptz, 'https://www.sec.gov/Archives/edgar/data/1045810/legacy889.htm', 'Legacy body text')`,
      [secSrcId, accnLegacy, `sec:NVDA:${accnLegacy}`],
    );

    await writeFile(
      snapFile,
      JSON.stringify({
        filings: [
          {
            ticker: "NVDA",
            form: "8-K",
            accessionNo: accnNamed,
            filedDate: "2026-01-23",
            acceptedAt: "2026-01-23T21:00:00.000Z",
            items: "5.02",
            url: `https://www.sec.gov/Archives/edgar/data/1045810/${accnNamed.replace(/-/g, "")}/nvda-8k.htm`,
            summaryText: "NVDA Form 8-K Item 5.02: Persis Drell resigned from the Board of Directors.",
          },
          {
            ticker: "NVDA",
            form: "8-K",
            accessionNo: accnLegacy,
            filedDate: "2026-02-01",
            acceptedAt: "2026-02-01T21:00:00.000Z",
            url: "https://www.sec.gov/Archives/edgar/data/1045810/legacy889.htm",
            summaryText: "Updated snapshot text for legacy filing.",
          },
        ],
        metrics: [
          {
            companyTicker: "NVDA",
            metricName: "revenue",
            periodType: "QTD",
            fiscalPeriod: "FY2027-Q1",
            periodStart: "2026-01-26",
            periodEnd: "2026-04-26",
            filedDate: "2026-05-20",
            acceptedAt: null,
            disclosedAt: "2026-05-20T23:59:59.000Z",
            value: 80_000_000_000,
            unit: "USD",
            xbrlTag: "yahoo-finance:OperatingRevenue",
            frame: "CY2026Q1",
            filingType: "10-Q",
            accessionNo: accnFin,
            isAmended: false,
            sourceUrl: "https://finance.yahoo.com/quote/NVDA/financials/",
          },
        ],
        peopleEvents: [
          {
            companyTicker: "NVDA",
            personName: "Persis Drell",
            role: "Director",
            changeType: "executive_disclosure_8k_502",
            eventDate: "2026-01-23",
            disclosedAt: "2026-01-23T21:00:00.000Z",
            evidenceTier: 1,
            status: "confirmed",
            summary: "Persis Drell resigned from the Board of Directors.",
            sourceUrl: `https://www.sec.gov/Archives/edgar/data/1045810/${accnNamed.replace(/-/g, "")}/nvda-8k.htm`,
          },
        ],
      }),
    );

    const liveFetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes("/submissions/")) {
        return new Response(
          JSON.stringify({
            filings: {
              recent: {
                accessionNumber: [accnNamed, accnLegacy],
                filingDate: ["2026-01-23", "2026-02-01"],
                acceptanceDateTime: ["2026-01-23T21:00:00.000Z", "2026-02-01T21:00:00.000Z"],
                form: ["8-K", "8-K"],
                primaryDocument: ["nvda-8k.htm", "legacy889.htm"],
                primaryDocDescription: ["Form 8-K", "Form 8-K"],
                items: [["5.02"], []],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          facts: {
            "us-gaap": {
              Revenues: {
                units: {
                  USD: [
                    {
                      start: "2026-01-26",
                      end: "2026-04-26",
                      val: 81_615_000_000,
                      accn: accnFin,
                      fy: 2027,
                      fp: "Q1",
                      form: "10-Q",
                      filed: "2026-05-20",
                      frame: "CY2026Q1",
                    },
                  ],
                },
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const offlineFetch = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;

    const adapter = new SecEdgarAdapter(snapFile);
    // 1. Live first: inserts official us-gaap:Revenues (81.615B) + placeholder 8-K 5.02 + dedups legacy 889
    await runIngestion(pool, { tickers: ["NVDA"], adapters: [adapter], fetchImpl: liveFetch });
    // 2. Snapshot fallback next: MUST NOT overwrite official XBRL with Yahoo 80B, MUST upgrade placeholder -> Persis Drell
    await runIngestion(pool, { tickers: ["NVDA"], adapters: [adapter], fetchImpl: offlineFetch });
    // 3. Live again: MUST NOT re-insert placeholder alongside Persis Drell or duplicate legacy raw_item
    await runIngestion(pool, { tickers: ["NVDA"], adapters: [adapter], fetchImpl: liveFetch });

    // Verify official XBRL metric stayed intact
    const trends = await queryFinancialTrends(pool, {
      ticker: "NVDA",
      metrics: ["revenue"],
      periodType: "QTD",
      asOfDate: new Date("2026-05-25T00:00:00Z"),
    });
    const q1 = trends.metrics.find((m) => m.periodEnd === "2026-04-26");
    expect(q1).toBeDefined();
    expect(q1!.value).toBe(81_615_000_000);
    expect(q1!.xbrlTag).toBe("us-gaap:Revenues");

    // Verify Persis Drell replaced placeholder with strictly 1 people_timeline row for that filing
    const peopleRows = await pool.query<{ person_name: string }>(
      `SELECT pt.person_name FROM people_timeline pt
       JOIN raw_items r ON r.id = pt.raw_item_id
       WHERE r.external_id = $1`,
      [accnNamed],
    );
    expect(peopleRows.rows).toEqual([{ person_name: "Persis Drell" }]);

    // Verify legacy raw_item was NOT duplicated
    const legacyCount = await pool.query<{ c: string }>(
      "SELECT count(*)::text AS c FROM raw_items WHERE external_id = $1",
      [accnLegacy],
    );
    expect(Number(legacyCount.rows[0]!.c)).toBe(1);
  });

  it("enforces owner-company official attribution, Twitter/X executive path, and directional in-window chunk selection", async () => {
    const msft = await pool.query<{ id: string }>("SELECT id FROM companies WHERE ticker = 'MSFT'");
    const openai = await pool.query<{ id: string }>("SELECT id FROM companies WHERE ticker = 'OPENAI'");
    const nvdaBlog = await pool.query<{ id: string }>(
      "SELECT id FROM sources WHERE source_type = 'rss' AND name = 'NVIDIA Official Blog' LIMIT 1",
    );
    const msftId = Number(msft.rows[0]!.id);
    const openaiId = Number(openai.rows[0]!.id);
    const nvdaBlogId = Number(nvdaBlog.rows[0]!.id);

    // Cross-company official blog (NVIDIA Official Blog mentioning Microsoft) MUST NOT trigger MSFT management_tone_shift
    for (const [idx, ts, body] of [
      [1, "2026-07-05T10:00:00Z", "NVIDIA and Microsoft collaborate on robust confident scaling expansion."],
      [2, "2026-07-10T10:00:00Z", "NVIDIA praises Microsoft Azure strong breakthrough momentum."],
      [3, "2026-09-05T10:00:00Z", "NVIDIA discusses cautious Microsoft constraints, headwinds, and bottleneck risk."],
      [4, "2026-09-10T10:00:00Z", "NVIDIA notes cautious regulatory uncertainty and cost pressure for Microsoft clusters."],
    ] as const) {
      const r = await pool.query<{ id: string }>(
        `INSERT INTO raw_items (source_id, external_id, content_hash, url, title, published_at, body_text)
         VALUES ($1, $2, $3, $4, 'Cross-company Blog', $5::timestamptz, $6) RETURNING id`,
        [nvdaBlogId, `xco-${idx}`, `xco-hash-${idx}`, `https://blogs.nvidia.com/xco-${idx}`, ts, body],
      );
      await pool.query(
        `INSERT INTO evidence_chunks (raw_item_id, company_id, location_ref, char_start, char_end, quote_text)
         VALUES ($1, $2, 'p1', 0, $3, $4)`,
        [Number(r.rows[0]!.id), msftId, body.length, body],
      );
    }
    const msftSigs = await detectSignals(pool, { ticker: "MSFT", asOfDate: new Date("2026-09-15T23:59:59Z") });
    expect(msftSigs.some((s) => s.signalType === "management_tone_shift")).toBe(false);

    // Official executive Twitter/X path + directional in-window chunk selection with long body (>8000 chars) and neutral recent filler
    const xExecSnap = path.join(tmpDir, "x-exec.json");
    const longPadding = "Neutral operational log sentence for context spacing. ".repeat(160); // > 8400 chars
    await writeFile(
      xExecSnap,
      JSON.stringify({
        items: [
          {
            externalId: "x-oa-b1",
            author: "@sama",
            publishedAt: "2026-07-05T10:00:00Z",
            url: "https://x.com/sama/status/1",
            bodyText: "OpenAI is confident in scaling robust expansion and record breakthrough momentum.",
            companyTickersHint: ["OPENAI"],
            isOfficialExecutive: true,
            officialTickers: ["OPENAI"],
          },
          {
            externalId: "x-oa-b2",
            author: "@sama",
            publishedAt: "2026-07-12T10:00:00Z",
            url: "https://x.com/sama/status/2",
            bodyText: "OpenAI commits strong investment and accelerating scaling capacity.",
            companyTickersHint: ["OPENAI"],
            isOfficialExecutive: true,
            officialTickers: ["OPENAI"],
          },
          {
            externalId: "x-oa-r1",
            author: "@sama",
            publishedAt: "2026-09-04T10:00:00Z",
            url: "https://x.com/sama/status/3",
            bodyText: [
              "OpenAI notes one opportunity.",
              "OpenAI remains deeply cautious given macroeconomic headwinds, regulatory constraints, bottleneck volatility, and cost pressure.",
              longPadding,
              "Out-of-window post-8000-char cautious headwind constraint risk slowdown pressure.",
            ].join("\n\n"),
            companyTickersHint: ["OPENAI"],
            isOfficialExecutive: true,
            officialTickers: ["OPENAI"],
          },
          {
            externalId: "x-oa-r2",
            author: "@gdb",
            publishedAt: "2026-09-05T10:00:00Z",
            url: "https://x.com/gdb/status/4",
            bodyText: "OpenAI flags cautious supply bottleneck, regulatory compliance uncertainty, and headwinds.",
            companyTickersHint: ["OPENAI"],
            isOfficialExecutive: true,
            officialTickers: ["OPENAI"],
          },
          // 9 newer neutral executive posts that must NOT crowd out the 2 actually-contributing cautious posts
          ...Array.from({ length: 9 }, (_, i) => ({
            externalId: `x-oa-neut-${i}`,
            author: "@sama",
            publishedAt: `2026-09-${String(6 + i).padStart(2, "0")}T10:00:00Z`,
            url: `https://x.com/sama/status/neut-${i}`,
            bodyText: `OpenAI weekly townhall agenda item number ${i + 1}.`,
            companyTickersHint: ["OPENAI"],
            isOfficialExecutive: true,
            officialTickers: ["OPENAI"],
          })),
        ],
      }),
    );

    const noopFetch = (async () => new Response("", { status: 200 })) as unknown as typeof fetch;
    await runIngestion(pool, {
      tickers: ["OPENAI"],
      adapters: [new TwitterXAdapter(xExecSnap)],
      fetchImpl: noopFetch,
    });

    const oaSigs = await detectSignals(pool, {
      ticker: "OPENAI",
      asOfDate: new Date("2026-09-15T23:59:59Z"),
      toneDeltaThreshold: 0.15,
    });
    const oaTone = oaSigs.find((s) => s.signalType === "management_tone_shift");
    expect(oaTone).toBeDefined();
    expect((oaTone!.metadata as { delta: number }).delta).toBeLessThan(0);
    // Contributing cautious posts x-oa-r1 & x-oa-r2 MUST be in evidenceRefs despite 9 newer neutral posts
    const citedUrls = oaTone!.evidenceRefs.map((r) => r.url);
    expect(citedUrls).toContain("https://x.com/sama/status/3");
    expect(citedUrls).toContain("https://x.com/gdb/status/4");
    // Cited chunk for x-oa-r1 MUST be within [0, 8000) and match cautious direction (not "one opportunity" or post-8000 tail)
    const r1Ref = oaTone!.evidenceRefs.find((r) => r.url === "https://x.com/sama/status/3")!;
    const chRow = await pool.query<{ char_start: number; quote_text: string }>(
      "SELECT char_start, quote_text FROM evidence_chunks WHERE id = $1 AND company_id = $2",
      [r1Ref.chunkId, openaiId],
    );
    expect(chRow.rows[0]!.char_start).toBeLessThan(8000);
    expect(chRow.rows[0]!.quote_text).toContain("deeply cautious");
  });
});
