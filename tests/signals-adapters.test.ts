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

    // Seed legacy main-style body-hashed SEC raw_items AND legacy main 8-K 5.02 placeholder people_timeline row
    const secSrc = await pool.query<{ id: string }>("SELECT id FROM sources WHERE source_type = 'sec_edgar' LIMIT 1");
    const secSrcId = Number(secSrc.rows[0]!.id);
    const nvdaRow = await pool.query<{ id: string }>("SELECT id FROM companies WHERE ticker = 'NVDA'");
    const nvdaCompanyId = Number(nvdaRow.rows[0]!.id);
    const legacyNamedRaw = await pool.query<{ id: string }>(
      `INSERT INTO raw_items (source_id, external_id, content_hash, event_cluster_id, title, author, published_at, url, body_text)
       VALUES ($1, $2, 'legacy-main-body-hash-888', $3, 'NVDA SEC 8-K filed 2026-01-23 (Items: 5.02)', 'NVIDIA Corporation',
               '2026-01-23T21:00:00Z'::timestamptz, $4, 'Legacy main 8-K Item 5.02 filing body')
       RETURNING id`,
      [
        secSrcId,
        accnNamed,
        `sec:NVDA:${accnNamed}`,
        `https://www.sec.gov/Archives/edgar/data/1045810/${accnNamed.replace(/-/g, "")}/nvda-8k.htm`,
      ],
    );
    await pool.query(
      `INSERT INTO people_timeline (company_id, person_name, role, change_type, event_date, disclosed_at, evidence_tier, status, raw_item_id, summary)
       VALUES ($1, 'SEC 8-K Item 5.02 Officer/Director Disclosure (2026-01-23)', 'Executive / Director',
               'executive_disclosure_8k_502', '2026-01-23'::date, '2026-01-23T21:00:00Z'::timestamptz, 1, 'confirmed', $2,
               'Legacy main placeholder 8-K 5.02 row')`,
      [nvdaCompanyId, Number(legacyNamedRaw.rows[0]!.id)],
    );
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
          {
            companyTicker: "NVDA",
            metricName: "gross_margin",
            periodType: "QTD",
            fiscalPeriod: "FY2027-Q1",
            periodStart: "2026-01-26",
            periodEnd: "2026-04-26",
            filedDate: "2026-05-20",
            acceptedAt: null,
            disclosedAt: "2026-05-21T23:59:59.000Z",
            value: 68.5,
            unit: "percent",
            xbrlTag: "derived-yahoo-finance:gross_profit/revenue",
            frame: "CY2026Q1",
            filingType: "10-Q",
            accessionNo: null,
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
              GrossProfit: {
                units: {
                  USD: [
                    {
                      start: "2026-01-26",
                      end: "2026-04-26",
                      val: 61_211_250_000,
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
    // 1. Live first: inserts official us-gaap:Revenues (81.615B) + derived gross_margin (75%), dedups legacy 888 & 889
    await runIngestion(pool, { tickers: ["NVDA"], adapters: [adapter], fetchImpl: liveFetch });
    // 2. Snapshot fallback next: MUST NOT overwrite official XBRL with Yahoo 80B or derived-yahoo-finance 68.5%,
    //    and MUST replace legacy main placeholder ("SEC 8-K Item 5.02 Officer/Director Disclosure...") with Persis Drell
    await runIngestion(pool, { tickers: ["NVDA"], adapters: [adapter], fetchImpl: offlineFetch });

    // Assert IMMEDIATELY AFTER step 2 (before any step 3 live re-run) that official XBRL values & derived margin stayed intact!
    const trendsAfterSnap = await queryFinancialTrends(pool, {
      ticker: "NVDA",
      metrics: ["revenue", "gross_margin"],
      periodType: "QTD",
      asOfDate: new Date("2026-05-25T00:00:00Z"),
    });
    const q1RevMid = trendsAfterSnap.metrics.find((m) => m.metricName === "revenue" && m.periodEnd === "2026-04-26");
    expect(q1RevMid).toBeDefined();
    expect(q1RevMid!.value).toBe(81_615_000_000);
    expect(q1RevMid!.xbrlTag).toBe("us-gaap:Revenues");
    const q1GmMid = trendsAfterSnap.metrics.find((m) => m.metricName === "gross_margin" && m.periodEnd === "2026-04-26");
    expect(q1GmMid).toBeDefined();
    expect(q1GmMid!.value).toBe(75);
    expect(q1GmMid!.xbrlTag).toBe("derived:gross_profit/revenue");

    // 3. Live again: MUST NOT re-insert placeholder alongside Persis Drell or duplicate legacy raw_items
    await runIngestion(pool, { tickers: ["NVDA"], adapters: [adapter], fetchImpl: liveFetch });

    // Verify legacy main placeholder was cleanly replaced by Persis Drell (strictly 1 row)
    const peopleRows = await pool.query<{ person_name: string }>(
      `SELECT pt.person_name FROM people_timeline pt
       JOIN raw_items r ON r.id = pt.raw_item_id
       WHERE r.external_id = $1`,
      [accnNamed],
    );
    expect(peopleRows.rows).toEqual([{ person_name: "Persis Drell" }]);

    // Verify legacy raw_items were NOT duplicated
    const legacyCount = await pool.query<{ c: string }>(
      "SELECT count(*)::text AS c FROM raw_items WHERE external_id = ANY($1::text[])",
      [[accnNamed, accnLegacy]],
    );
    expect(Number(legacyCount.rows[0]!.c)).toBe(2);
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
    // Verify cited chunk for x-oa-r1 is strictly inside scored window and matches cautious direction
    const r1Ref = oaTone!.evidenceRefs.find((r) => r.url === "https://x.com/sama/status/3")!;
    const chRow = await pool.query<{ char_start: number; quote_text: string }>(
      "SELECT char_start, quote_text FROM evidence_chunks WHERE id = $1 AND company_id = $2",
      [r1Ref.chunkId, openaiId],
    );
    expect(chRow.rows[0]!.char_start).toBeLessThan(8000);
    expect(chRow.rows[0]!.quote_text).toContain("deeply cautious");

    // Verify Twitter/X with isOfficialExecutive: true but OMITTED officialTickers does NOT leak to MSFT via multi-company hints (snapshot & RSS mirror)
    const xLeakSnap = path.join(tmpDir, "x-leak.json");
    await writeFile(
      xLeakSnap,
      JSON.stringify({
        items: [
          {
            externalId: "x-multi-1",
            author: "@sama",
            publishedAt: "2026-10-05T10:00:00Z",
            url: "https://x.com/sama/status/m1",
            bodyText: "OpenAI and Microsoft celebrate robust confident scaling momentum.",
            companyTickersHint: ["OPENAI", "MSFT"],
            isOfficialExecutive: true,
          },
          {
            externalId: "x-multi-2",
            author: "@sama",
            publishedAt: "2026-10-10T10:00:00Z",
            url: "https://x.com/sama/status/m2",
            bodyText: "OpenAI and Microsoft accelerate strong expanding capacity.",
            companyTickersHint: ["OPENAI", "MSFT"],
            isOfficialExecutive: true,
          },
          {
            externalId: "x-multi-3",
            author: "@sama",
            publishedAt: "2026-12-05T10:00:00Z",
            url: "https://x.com/sama/status/m3",
            bodyText: "OpenAI and Microsoft face cautious constraints, headwinds, and bottleneck risk.",
            companyTickersHint: ["OPENAI", "MSFT"],
            isOfficialExecutive: true,
          },
          {
            externalId: "x-multi-4",
            author: "@sama",
            publishedAt: "2026-12-10T10:00:00Z",
            url: "https://x.com/sama/status/m4",
            bodyText: "OpenAI and Microsoft note cautious regulatory uncertainty and cost pressure.",
            companyTickersHint: ["OPENAI", "MSFT"],
            isOfficialExecutive: true,
          },
        ],
      }),
    );
    await runIngestion(pool, {
      tickers: ["MSFT", "OPENAI"],
      adapters: [new TwitterXAdapter(xLeakSnap)],
      fetchImpl: noopFetch,
    });
    const msftMultiSigs = await detectSignals(pool, {
      ticker: "MSFT",
      asOfDate: new Date("2026-12-15T23:59:59Z"),
    });
    expect(msftMultiSigs.some((s) => s.signalType === "management_tone_shift")).toBe(false);

    // Verify straddling chunk boundary + separate long title window alignment:
    // A 3000-char separate title leaves only ~4999 chars of body in [0, 8000); a chunk straddling char 4999
    // whose cautious terms only appear past char 5005 MUST NOT beat an earlier in-window cautious chunk!
    const msftBlog = await pool.query<{ id: string }>(
      "SELECT id FROM sources WHERE source_type = 'rss' AND name = 'Microsoft Official Blog' LIMIT 1",
    );
    const msftBlogId = Number(msftBlog.rows[0]!.id);
    const longTitle = `Microsoft Quarterly Architecture Briefing ${"A".repeat(2958)}`; // 3000 chars
    // 1 confident ("strong") + 2 cautious ("cautious", "headwinds") => score -0.3333 so a -1.0 unscored straddle tail WOULD beat it under buggy code!
    const p1Text = "Microsoft notes strong demand yet cautious headwinds.";
    const padToBoundary = " ".repeat(1) + "B".repeat(4910); // pushes straddling chunk start inside [0, 4999)
    // Purely neutral prefix inside window (0.0), followed by strongly cautious suffix AFTER cutoff (-1.0)
    const straddlePrefix = "Neutral wording inside the scored window before cutoff. ";
    const straddleSuffix = "cautious constraints headwinds bottleneck regulatory volatility cost pressure slowdown risk";
    const straddleChunk = `${straddlePrefix}${straddleSuffix}`;
    const fullStraddleBody = `${p1Text}\n\n${padToBoundary}\n\n${straddleChunk}`;

    for (const [idx, ts, title, body] of [
      [1, "2026-10-02T10:00:00Z", "MSFT Base 1", "Microsoft is confident in robust expansion and strong record momentum."],
      [2, "2026-10-08T10:00:00Z", "MSFT Base 2", "Microsoft commits accelerating scaling investment and leading breakthrough."],
      [3, "2026-12-06T10:00:00Z", "MSFT Recent 1", "Microsoft notes cautious supply constraints and macroeconomic headwinds."],
    ] as const) {
      const r = await pool.query<{ id: string }>(
        `INSERT INTO raw_items (source_id, external_id, content_hash, url, title, published_at, body_text)
         VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7) RETURNING id`,
        [msftBlogId, `msft-win-${idx}`, `msft-win-hash-${idx}`, `https://blogs.microsoft.com/win-${idx}`, title, ts, body],
      );
      await pool.query(
        `INSERT INTO evidence_chunks (raw_item_id, company_id, location_ref, char_start, char_end, quote_text)
         VALUES ($1, $2, 'p1', 0, $3, $4)`,
        [Number(r.rows[0]!.id), msftId, body.length, body],
      );
    }
    const straddleRaw = await pool.query<{ id: string }>(
      `INSERT INTO raw_items (source_id, external_id, content_hash, url, title, published_at, body_text)
       VALUES ($1, 'msft-straddle', 'msft-straddle-hash', 'https://blogs.microsoft.com/straddle', $2, '2026-12-08T10:00:00Z'::timestamptz, $3)
       RETURNING id`,
      [msftBlogId, longTitle, fullStraddleBody],
    );
    const straddleRid = Number(straddleRaw.rows[0]!.id);
    const straddleStart = fullStraddleBody.indexOf(straddleChunk);
    await pool.query(
      `INSERT INTO evidence_chunks (raw_item_id, company_id, location_ref, char_start, char_end, quote_text)
       VALUES ($1, $2, 'p_in_window', 0, $3, $4),
              ($1, $2, 'p_straddle', $5, $6, $7)`,
      [
        straddleRid,
        msftId,
        p1Text.length,
        p1Text,
        straddleStart,
        straddleStart + straddleChunk.length,
        straddleChunk,
      ],
    );

    // Also insert an article whose 8000-char title exhausts the entire scoring budget -> must cite "title" with chunkId undefined (NOT unscored body chunk!)
    const hugeTitle = `Microsoft cautious headwinds constraints bottleneck ${"Z".repeat(7960)}`;
    const unscoredBody = "Unscored body paragraph that never entered the 8000-char scoring window.";
    const hugeTitleRaw = await pool.query<{ id: string }>(
      `INSERT INTO raw_items (source_id, external_id, content_hash, url, title, published_at, body_text)
       VALUES ($1, 'msft-huge-title', 'msft-huge-title-hash', 'https://blogs.microsoft.com/huge-title', $2, '2026-12-09T10:00:00Z'::timestamptz, $3)
       RETURNING id`,
      [msftBlogId, hugeTitle, unscoredBody],
    );
    await pool.query(
      `INSERT INTO evidence_chunks (raw_item_id, company_id, location_ref, char_start, char_end, quote_text)
       VALUES ($1, $2, 'p_unscored', 0, $3, $4)`,
      [Number(hugeTitleRaw.rows[0]!.id), msftId, unscoredBody.length, unscoredBody],
    );

    const msftWinSigs = await detectSignals(pool, {
      ticker: "MSFT",
      asOfDate: new Date("2026-12-15T23:59:59Z"),
    });
    const msftWinTone = msftWinSigs.find((s) => s.signalType === "management_tone_shift");
    expect(msftWinTone).toBeDefined();
    const straddleRef = msftWinTone!.evidenceRefs.find((r) => r.url === "https://blogs.microsoft.com/straddle")!;
    expect(straddleRef.locationRef).toBe("p_in_window");
    const hugeTitleRef = msftWinTone!.evidenceRefs.find((r) => r.url === "https://blogs.microsoft.com/huge-title")!;
    expect(hugeTitleRef.chunkId).toBeUndefined();
    expect(hugeTitleRef.locationRef).toBe("title");

    // Verify 003_seed_sources_v2.sql upgrades legacy main YouTube config without overwriting user `official: false` or `enabled: false`
    const { readFile } = await import("node:fs/promises");
    await pool.query(
      `UPDATE sources
       SET enabled = false,
           config = '{"channels":[{"name":"NVIDIA","channelId":"UCHuiy8bXnmK5nisYHUd1J5g","tickers":["NVDA"]},{"name":"OpenAI","channelId":"UCXZCJLdBC09xxGZ6gcdrc6A","tickers":["OPENAI"]},{"name":"Google DeepMind","channelId":"UCP7jMXSY2xbc3KCAE0MHQ-A","tickers":["GOOGL"],"official":false},{"name":"User Custom","channelId":"UC_CUSTOM_123","tickers":["NVDA"],"official":false}]}'::jsonb
       WHERE source_type = 'youtube' AND name = 'YouTube Official & Tech Channels'`,
    );
    const sql003 = await readFile(path.resolve(process.cwd(), "sql", "003_seed_sources_v2.sql"), "utf-8");
    await pool.query(sql003);
    const upgradedYt = await pool.query<{ enabled: boolean; config: { channels: Array<{ channelId: string; official?: boolean }> } }>(
      `SELECT enabled, config FROM sources WHERE source_type = 'youtube' AND name = 'YouTube Official & Tech Channels'`,
    );
    expect(upgradedYt.rows[0]!.enabled).toBe(false);
    const chMap = new Map(upgradedYt.rows[0]!.config.channels.map((c) => [c.channelId, c]));
    expect(chMap.get("UCHuiy8bXnmK5nisYHUd1J5g")?.official).toBe(true); // legacy NVIDIA backfilled
    expect(chMap.get("UCXZCJLdBC09xxGZ6gcdrc6A")?.official).toBe(true); // legacy OpenAI backfilled
    expect(chMap.get("UCP7jMXSY2xbc3KCAE0MHQ-A")?.official).toBe(false); // explicit user false preserved!
    expect(chMap.get("UC_CUSTOM_123")?.official).toBe(false); // user custom channel preserved!
    expect(chMap.has("UCsMica-v34Irf9KVTh6xx-g")).toBe(true); // new default Microsoft Developer merged!
  });
});
