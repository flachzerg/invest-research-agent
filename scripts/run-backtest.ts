import { randomUUID } from "node:crypto";
import { loadConfig } from "../src/config.js";
import { ContextCompiler } from "../src/modules/context-builder/compiler.js";
import { detectSignals } from "../src/modules/data-engine/signals/detector.js";
import { createPool } from "../src/modules/data-engine/storage/pool.js";
import {
  getCompanyByTicker,
  getPeopleChanges,
  getSignals,
  queryFinancialTrends,
  searchEvidence,
} from "../src/modules/data-engine/storage/queries.js";
import { verifyAndFinalizeReport } from "../src/modules/verifier/verifier.js";

const TICKERS = ["NVDA", "MSFT", "META", "GOOGL", "TSM", "OPENAI"];
const REPLAY_WEEKS = [
  "2026-12-04T23:59:59.999Z",
  "2026-12-11T23:59:59.999Z",
  "2026-12-18T23:59:59.999Z",
  "2026-12-25T23:59:59.999Z",
];

async function main() {
  const cfg = loadConfig();
  const pool = createPool(cfg.databaseUrl);

  try {
    // 1. Database overview & incremental update runs
    const ingestRuns = await pool.query<{
      id: string;
      mode: string;
      status: string;
      started_at: string;
      finished_at: string | null;
      items_fetched: number;
      items_inserted: number;
      items_deduped: number;
      chunks_created: number;
      error_summary: string | null;
    }>(
      `SELECT id, mode, status, started_at::text, finished_at::text,
              items_fetched, items_inserted, items_deduped, chunks_created, error_summary
       FROM ingest_runs
       ORDER BY id ASC`,
    );

    const bySource = await pool.query<{
      source_type: string;
      credibility_tier: number;
      raw_items: number;
      chunks: number;
    }>(
      `SELECT s.source_type, MIN(s.credibility_tier)::int AS credibility_tier,
              COUNT(DISTINCT r.id)::int AS raw_items,
              COUNT(ec.id)::int AS chunks
       FROM sources s
       LEFT JOIN raw_items r ON r.source_id = s.id
       LEFT JOIN evidence_chunks ec ON ec.raw_item_id = r.id
       GROUP BY s.source_type
       ORDER BY s.source_type`,
    );

    const byCompany = await pool.query<{
      ticker: string;
      is_public: boolean;
      chunks: number;
      metrics: number;
      people: number;
    }>(
      `SELECT c.ticker, c.is_public,
              (SELECT COUNT(*)::int FROM evidence_chunks ec WHERE ec.company_id = c.id) AS chunks,
              (SELECT COUNT(*)::int FROM financial_metrics fm WHERE fm.company_id = c.id) AS metrics,
              (SELECT COUNT(*)::int FROM people_timeline pt WHERE pt.company_id = c.id) AS people
       FROM companies c
       ORDER BY c.id`,
    );

    // 2. Four-Week Historical Replay (Single-Source vs Cross-Source)
    const weeklyReplay: Array<{
      asOfDate: string;
      totalSignals: number;
      singleSourceCount: number;
      crossSourceCount: number;
      multiTypeCount: number;
      tier4OnlyCount: number;
      maxTier4Confidence: number | null;
      avgSingleConfidence: number | null;
      avgCrossConfidence: number | null;
      byType: Record<string, number>;
      signals: Array<{
        ticker: string;
        signalType: string;
        independentSourceCount: number;
        sourceTypes: string[];
        bestCredibilityTier: number;
        confidence: number;
        whatHappened: string;
      }>;
    }> = [];

    for (const weekIso of REPLAY_WEEKS) {
      const asOfDate = new Date(weekIso);
      const weekSignals: Array<{
        ticker: string;
        signalType: string;
        independentSourceCount: number;
        sourceTypes: string[];
        bestCredibilityTier: number;
        confidence: number;
        whatHappened: string;
      }> = [];

      for (const ticker of TICKERS) {
        const sigs = await detectSignals(pool, { ticker, asOfDate });
        for (const s of sigs) {
          weekSignals.push({
            ticker: s.ticker,
            signalType: s.signalType,
            independentSourceCount: s.independentSourceCount,
            sourceTypes: s.sourceTypes,
            bestCredibilityTier: s.bestCredibilityTier,
            confidence: s.confidence,
            whatHappened: s.whatHappened,
          });
        }
      }

      const single = weekSignals.filter((s) => s.independentSourceCount <= 1);
      const cross = weekSignals.filter((s) => s.independentSourceCount >= 2);
      const multiType = weekSignals.filter((s) => s.sourceTypes.length >= 2);
      const tier4Only = weekSignals.filter((s) => s.bestCredibilityTier === 4);
      const byType: Record<string, number> = {};
      for (const s of weekSignals) byType[s.signalType] = (byType[s.signalType] ?? 0) + 1;

      weeklyReplay.push({
        asOfDate: weekIso.slice(0, 10),
        totalSignals: weekSignals.length,
        singleSourceCount: single.length,
        crossSourceCount: cross.length,
        multiTypeCount: multiType.length,
        tier4OnlyCount: tier4Only.length,
        maxTier4Confidence:
          tier4Only.length > 0 ? Math.max(...tier4Only.map((s) => s.confidence)) : null,
        avgSingleConfidence:
          single.length > 0
            ? Number((single.reduce((a, b) => a + b.confidence, 0) / single.length).toFixed(3))
            : null,
        avgCrossConfidence:
          cross.length > 0
            ? Number((cross.reduce((a, b) => a + b.confidence, 0) / cross.length).toFixed(3))
            : null,
        byType,
        signals: weekSignals,
      });
    }

    // 3. Real Historical Point-in-Time Anti-Leakage Backtest (T1 = 2026-11-30 vs T2 = 2026-12-25 for NVDA)
    const T1 = new Date("2026-11-30T23:59:59.999Z");
    const T2 = new Date("2026-12-25T23:59:59.999Z");
    const nvda = (await getCompanyByTicker(pool, "NVDA"))!;

    const [finT1, finT2, evT1, evT2, peopleT1, peopleT2, sigT1, sigT2] = await Promise.all([
      queryFinancialTrends(pool, { ticker: "NVDA", periodType: "QTD", metrics: ["revenue"], asOfDate: T1 }),
      queryFinancialTrends(pool, { ticker: "NVDA", periodType: "QTD", metrics: ["revenue"], asOfDate: T2 }),
      searchEvidence(pool, { ticker: "NVDA", asOfDate: T1, limit: 100 }),
      searchEvidence(pool, { ticker: "NVDA", asOfDate: T2, limit: 100 }),
      getPeopleChanges(pool, { ticker: "NVDA", asOfDate: T1, limit: 50 }),
      getPeopleChanges(pool, { ticker: "NVDA", asOfDate: T2, limit: 50 }),
      getSignals(pool, { ticker: "NVDA", asOfDate: T1, limit: 50 }),
      getSignals(pool, { ticker: "NVDA", asOfDate: T2, limit: 50 }),
    ]);

    const t1LeakedEv = evT1.filter((e) => Date.parse(e.publishedAt) > T1.getTime()).length;
    const t1LeakedPeople = peopleT1.filter((p) => Date.parse(p.disclosedAt) > T1.getTime()).length;
    const t1LeakedSignals = sigT1.filter((s) => Date.parse(s.asOfDate) > T1.getTime()).length;

    // ContextCompiler check at T1 (persisted snapshot cleaned up immediately after check so DB stays clean)
    const probeRunId = randomUUID();
    const ctxT1 = await new ContextCompiler(pool).compile({
      runId: probeRunId,
      company: nvda,
      asOfDate: T1,
    });
    const ctxLeakedEv = ctxT1.retainedEvidence.filter((e) => Date.parse(e.publishedAt) > T1.getTime()).length;
    await pool.query("DELETE FROM context_snapshots WHERE run_id = $1::uuid", [probeRunId]);

    // Verifier future-citation probe using a real December NVDA chunk
    const decChunk = evT2.find((e) => Date.parse(e.publishedAt) > T1.getTime());
    let verifierBlockedFutureCitation = false;
    let verifierProbeChunkId: number | null = null;
    if (decChunk) {
      verifierProbeChunkId = decChunk.chunkId;
      const rptRes = await pool.query<{ id: string }>(
        `INSERT INTO reports (company_id, as_of_date, model_id, prompt_version, markdown_content, verification_status)
         VALUES ($1, $2::timestamptz, 'backtest/probe', 'v2.0', $3, 'pending')
         RETURNING id`,
        [
          nvda.id,
          T1.toISOString(),
          `## 1. 摘要\n- [事实-官方披露] 测试引用 T1 之后发布的真实证据 [ev:${decChunk.chunkId}]。`,
        ],
      );
      const probeReportId = Number(rptRes.rows[0]!.id);
      const verified = await verifyAndFinalizeReport(pool, { reportId: probeReportId });
      verifierBlockedFutureCitation =
        verified.blockedSamples.some((b) => b.category === "invalid_citation") &&
        verified.citationCoverage === 0;
      await pool.query("DELETE FROM reports WHERE id = $1", [probeReportId]);
    }

    const output = {
      generatedAt: new Date().toISOString(),
      ingestRuns: ingestRuns.rows,
      bySource: bySource.rows,
      byCompany: byCompany.rows,
      weeklyReplay,
      antiLeakageBacktest: {
        ticker: "NVDA",
        T1: T1.toISOString(),
        T2: T2.toISOString(),
        latestQtdRevenueAtT1: finT1.metrics[0]
          ? {
              fiscalPeriod: finT1.metrics[0].fiscalPeriod,
              periodEnd: finT1.metrics[0].periodEnd,
              filedDate: finT1.metrics[0].filedDate,
              value: finT1.metrics[0].value,
            }
          : null,
        latestQtdRevenueAtT2: finT2.metrics[0]
          ? {
              fiscalPeriod: finT2.metrics[0].fiscalPeriod,
              periodEnd: finT2.metrics[0].periodEnd,
              filedDate: finT2.metrics[0].filedDate,
              value: finT2.metrics[0].value,
            }
          : null,
        evidenceCountAtT1: evT1.length,
        evidenceCountAtT2: evT2.length,
        t1LeakedEvidence: t1LeakedEv,
        t1LeakedPeople,
        t1LeakedSignals,
        contextSnapshotT1Retained: ctxT1.retainedEvidence.length,
        contextSnapshotT1Leaked: ctxLeakedEv,
        verifierProbeChunkId,
        verifierBlockedFutureCitation,
      },
    };

    console.log(JSON.stringify(output, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
