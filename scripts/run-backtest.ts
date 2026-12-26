import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import { loadConfig } from "../src/config.js";
import { ContextCompiler } from "../src/modules/context-builder/compiler.js";
import { detectSignals } from "../src/modules/data-engine/signals/detector.js";
import { runMigrations } from "../src/modules/data-engine/storage/migrate.js";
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

const CLONE_TABLES = [
  { table: "companies", cols: ["id", "ticker", "name", "aliases", "is_public", "sector_tags", "cik", "created_at", "updated_at"] },
  { table: "sources", cols: ["id", "source_type", "name", "url", "publisher_group", "credibility_tier", "role_label", "config", "enabled", "created_at"] },
  { table: "raw_items", cols: ["id", "source_id", "external_id", "content_hash", "event_cluster_id", "title", "author", "published_at", "fetched_at", "url", "body_text", "metadata"] },
  { table: "evidence_chunks", cols: ["id", "raw_item_id", "company_id", "topic_tags", "location_ref", "quote_text", "char_start", "char_end", "created_at"] },
  {
    table: "financial_metrics",
    cols: [
      "id", "company_id", "metric_name", "period_type", "fiscal_period", "period_start", "period_end",
      "filed_date", "accepted_at", "disclosed_at", "value", "unit", "xbrl_tag", "frame",
      "filing_type", "accession_no", "is_amended", "source_url", "raw_item_id",
    ],
  },
  {
    table: "people_timeline",
    cols: [
      "id", "company_id", "person_name", "role", "change_type", "event_date",
      "disclosed_at", "evidence_tier", "status", "raw_item_id", "chunk_id", "summary", "source_url",
    ],
  },
  { table: "semantic_memory", cols: ["id", "scope", "company_id", "memory_key", "memory_value", "confidence", "source_note", "valid_from", "valid_to", "updated_at"] },
  { table: "episodic_memory", cols: ["id", "company_id", "report_id", "as_of_date", "memory_type", "key_hypotheses", "watched_signals", "thesis_summary", "created_at"] },
] as const;

const SANDBOX_TABLES_REVERSE_FK = [
  "context_snapshots",
  "semantic_memory",
  "episodic_memory",
  "tool_traces",
  "ingest_runs",
  "verification_logs",
  "reports",
  "signals",
  "people_timeline",
  "financial_metrics",
  "evidence_chunks",
  "raw_items",
  "sources",
  "companies",
] as const;

function buildSandboxedDatabaseUrl(baseUrl: string, schemaName: string): string {
  const parsed = new URL(baseUrl);
  const existingOptions = parsed.searchParams.get("options") ?? "";
  const cleanedOptions = existingOptions
    .replace(/(?:^|\s)-c\s+search_path=\S+/gi, "")
    .replace(/(?:^|\s)--search_path=\S+/gi, "")
    .trim();
  const nextOptions = cleanedOptions
    ? `${cleanedOptions} -c search_path=${schemaName},public`
    : `-c search_path=${schemaName},public`;
  parsed.searchParams.set("options", nextOptions);
  return parsed.toString();
}

async function main() {
  const cfg = loadConfig();
  const readPool = new Pool({ connectionString: cfg.databaseUrl });
  const tempSchema = `backtest_sandbox_${Date.now()}_${randomUUID().slice(0, 8)}`;
  const sandboxPool = new Pool({
    connectionString: buildSandboxedDatabaseUrl(cfg.databaseUrl, tempSchema),
  });
  let schemaCreated = false;

  try {
    // 1. Read-only snapshot of ingest_runs & corpus distribution from public schema (zero mutation on public)
    const ingestRuns = await readPool.query<{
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
       FROM public.ingest_runs
       ORDER BY id ASC`,
    );

    const bySource = await readPool.query<{
      source_type: string;
      credibility_tier: number;
      raw_items: number;
      chunks: number;
    }>(
      `SELECT s.source_type, MIN(s.credibility_tier)::int AS credibility_tier,
              COUNT(DISTINCT r.id)::int AS raw_items,
              COUNT(ec.id)::int AS chunks
       FROM public.sources s
       LEFT JOIN public.raw_items r ON r.source_id = s.id
       LEFT JOIN public.evidence_chunks ec ON ec.raw_item_id = r.id
       GROUP BY s.source_type
       ORDER BY s.source_type`,
    );

    const byCompany = await readPool.query<{
      ticker: string;
      is_public: boolean;
      chunks: number;
      metrics: number;
      people: number;
    }>(
      `SELECT c.ticker, c.is_public,
              (SELECT COUNT(*)::int FROM public.evidence_chunks ec WHERE ec.company_id = c.id) AS chunks,
              (SELECT COUNT(*)::int FROM public.financial_metrics fm WHERE fm.company_id = c.id) AS metrics,
              (SELECT COUNT(*)::int FROM public.people_timeline pt WHERE pt.company_id = c.id) AS people
       FROM public.companies c
       ORDER BY c.id`,
    );

    // 2. Clone public fact tables into an isolated ephemeral sandbox schema so signal replay,
    //    ContextCompiler snapshots, and Verifier probes NEVER mutate public rows or sequences.
    await readPool.query(`CREATE SCHEMA "${tempSchema}"`);
    schemaCreated = true;

    const schemaCheck = await sandboxPool.query<{ current_schema: string }>(
      "SELECT current_schema() AS current_schema",
    );
    if (schemaCheck.rows[0]?.current_schema !== tempSchema) {
      throw new Error(
        `Sandbox isolation check failed: expected current_schema()="${tempSchema}", got "${schemaCheck.rows[0]?.current_schema ?? "null"}". Aborting before touching any tables.`,
      );
    }

    await runMigrations(sandboxPool);
    await sandboxPool.query(
      `TRUNCATE TABLE ${SANDBOX_TABLES_REVERSE_FK.map((t) => `"${tempSchema}".${t}`).join(", ")} RESTART IDENTITY`,
    );
    for (const spec of CLONE_TABLES) {
      const colList = spec.cols.join(", ");
      const selectList = spec.table === "episodic_memory"
        ? spec.cols.map((c) => (c === "report_id" ? "NULL::bigint AS report_id" : c)).join(", ")
        : colList;
      await sandboxPool.query(
        `INSERT INTO "${tempSchema}".${spec.table} (${colList}) SELECT ${selectList} FROM public.${spec.table} ORDER BY id ASC`,
      );
      await sandboxPool.query(
        `SELECT setval(pg_get_serial_sequence('"${tempSchema}".${spec.table}', 'id'), COALESCE((SELECT MAX(id) FROM "${tempSchema}".${spec.table}), 1), true)`,
      );
    }

    // 3. Four-Week Historical Replay (Single-Source vs Cross-Source) inside isolated sandbox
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

    const allReplayedSignals: Array<{
      signalType: string;
      independentSourceCount: number;
      sourceTypes: string[];
      bestCredibilityTier: number;
      confidence: number;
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
        const sigs = await detectSignals(sandboxPool, { ticker, asOfDate });
        for (const s of sigs) {
          const item = {
            ticker: s.ticker,
            signalType: s.signalType,
            independentSourceCount: s.independentSourceCount,
            sourceTypes: s.sourceTypes,
            bestCredibilityTier: s.bestCredibilityTier,
            confidence: s.confidence,
            whatHappened: s.whatHappened,
          };
          weekSignals.push(item);
          allReplayedSignals.push(item);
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

    const allSingle = allReplayedSignals.filter((s) => s.independentSourceCount <= 1);
    const allCross = allReplayedSignals.filter((s) => s.independentSourceCount >= 2);
    const allMultiType = allReplayedSignals.filter((s) => s.sourceTypes.length >= 2);
    const allByType: Record<string, number> = {};
    for (const s of allReplayedSignals) allByType[s.signalType] = (allByType[s.signalType] ?? 0) + 1;

    const weeklySummary = {
      totalSignals: allReplayedSignals.length,
      singleSourceCount: allSingle.length,
      crossSourceCount: allCross.length,
      multiTypeCount: allMultiType.length,
      avgSingleConfidenceWeighted:
        allSingle.length > 0
          ? Number((allSingle.reduce((a, b) => a + b.confidence, 0) / allSingle.length).toFixed(3))
          : null,
      avgCrossConfidenceWeighted:
        allCross.length > 0
          ? Number((allCross.reduce((a, b) => a + b.confidence, 0) / allCross.length).toFixed(3))
          : null,
      byType: allByType,
    };

    // 4. Real Historical Point-in-Time Anti-Leakage Backtest (T1 = 2026-11-30 vs T2 = 2026-12-25 for NVDA)
    const T1 = new Date("2026-11-30T23:59:59.999Z");
    const T2 = new Date("2026-12-25T23:59:59.999Z");
    const nvda = (await getCompanyByTicker(sandboxPool, "NVDA"))!;

    const [finT1, finT2, evT1, evT2, totalEvCounts, peopleT1, peopleT2, sigT1, sigT2] = await Promise.all([
      queryFinancialTrends(sandboxPool, { ticker: "NVDA", periodType: "QTD", metrics: ["revenue"], asOfDate: T1 }),
      queryFinancialTrends(sandboxPool, { ticker: "NVDA", periodType: "QTD", metrics: ["revenue"], asOfDate: T2 }),
      searchEvidence(sandboxPool, { ticker: "NVDA", asOfDate: T1, limit: 100 }),
      searchEvidence(sandboxPool, { ticker: "NVDA", asOfDate: T2, limit: 100 }),
      sandboxPool.query<{ t1_total: number; t2_total: number }>(
        `SELECT
           COUNT(*) FILTER (WHERE r.published_at <= $2::timestamptz)::int AS t1_total,
           COUNT(*) FILTER (WHERE r.published_at <= $3::timestamptz)::int AS t2_total
         FROM evidence_chunks ec
         JOIN raw_items r ON r.id = ec.raw_item_id
         WHERE ec.company_id = $1`,
        [nvda.id, T1.toISOString(), T2.toISOString()],
      ),
      getPeopleChanges(sandboxPool, { ticker: "NVDA", asOfDate: T1, limit: 50 }),
      getPeopleChanges(sandboxPool, { ticker: "NVDA", asOfDate: T2, limit: 50 }),
      getSignals(sandboxPool, { ticker: "NVDA", asOfDate: T1, limit: 50 }),
      getSignals(sandboxPool, { ticker: "NVDA", asOfDate: T2, limit: 50 }),
    ]);

    // 1) Financial metrics leakage & visibility checks across ALL returned rows at BOTH T1 and T2
    const t1LeakedFinancials = finT1.metrics.filter((m) => Date.parse(m.disclosedAt) > T1.getTime()).length;
    const t2LeakedFinancials = finT2.metrics.filter((m) => Date.parse(m.disclosedAt) > T2.getTime()).length;
    const t1ContainsFy2027Q3 = finT1.metrics.some((m) => m.fiscalPeriod === "FY2027-Q3");
    const t2ContainsFy2027Q3 = finT2.metrics.some((m) => m.fiscalPeriod === "FY2027-Q3");

    // 2) Evidence search leakage checks at BOTH T1 and T2
    const t1LeakedEv = evT1.filter((e) => Date.parse(e.publishedAt) > T1.getTime()).length;
    const t2LeakedEv = evT2.filter((e) => Date.parse(e.publishedAt) > T2.getTime()).length;

    // 3) People timeline checks: BOTH disclosedAt AND linked raw_items.published_at <= cutoff at BOTH T1 and T2
    const countLeakedPeople = async (
      rows: Awaited<ReturnType<typeof getPeopleChanges>>,
      cutoff: Date,
    ): Promise<number> => {
      const rawIds = rows.map((p) => p.rawItemId).filter((id): id is number => id !== null);
      let leakedLinkedRaw = 0;
      if (rawIds.length > 0) {
        const linkedCheck = await sandboxPool.query<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM raw_items WHERE id = ANY($1::bigint[]) AND published_at > $2::timestamptz`,
          [rawIds, cutoff.toISOString()],
        );
        leakedLinkedRaw = linkedCheck.rows[0]!.c;
      }
      return rows.filter((p) => Date.parse(p.disclosedAt) > cutoff.getTime()).length + leakedLinkedRaw;
    };
    const [t1LeakedPeople, t2LeakedPeople] = await Promise.all([
      countLeakedPeople(peopleT1, T1),
      countLeakedPeople(peopleT2, T2),
    ]);

    // 4) Signals checks: BOTH asOfDate AND eventWindowEnd <= cutoff at BOTH T1 and T2
    const t1LeakedSignals = sigT1.filter(
      (s) => Date.parse(s.asOfDate) > T1.getTime() || Date.parse(s.eventWindowEnd) > T1.getTime(),
    ).length;
    const t2LeakedSignals = sigT2.filter(
      (s) => Date.parse(s.asOfDate) > T2.getTime() || Date.parse(s.eventWindowEnd) > T2.getTime(),
    ).length;

    // 5) ContextCompiler checks at BOTH T1 and T2 (inside isolated sandbox)
    const compiler = new ContextCompiler(sandboxPool);
    const [ctxT1, ctxT2] = await Promise.all([
      compiler.compile({ runId: randomUUID(), company: nvda, asOfDate: T1 }),
      compiler.compile({ runId: randomUUID(), company: nvda, asOfDate: T2 }),
    ]);
    const ctxT1LeakedEv = ctxT1.retainedEvidence.filter((e) => Date.parse(e.publishedAt) > T1.getTime()).length;
    const ctxT2LeakedEv = ctxT2.retainedEvidence.filter((e) => Date.parse(e.publishedAt) > T2.getTime()).length;

    // 6) Verifier citation probe using a real December NVDA chunk at BOTH T1 (must block) and T2 (must pass)
    const decChunk = evT2.find((e) => Date.parse(e.publishedAt) > T1.getTime());
    let verifierBlockedAtT1 = false;
    let verifierAllowedAtT2 = false;
    let verifierProbeChunkId: number | null = null;
    if (decChunk) {
      verifierProbeChunkId = decChunk.chunkId;
      const probeMd = `## 1. 摘要\n- [事实-官方披露] 核验十二月新增证据片段 [ev:${decChunk.chunkId}]。`;
      const [rptT1, rptT2] = await Promise.all([
        sandboxPool.query<{ id: string }>(
          `INSERT INTO reports (company_id, as_of_date, model_id, prompt_version, markdown_content, verification_status)
           VALUES ($1, $2::timestamptz, 'backtest/probe', 'v2.0', $3, 'pending') RETURNING id`,
          [nvda.id, T1.toISOString(), probeMd],
        ),
        sandboxPool.query<{ id: string }>(
          `INSERT INTO reports (company_id, as_of_date, model_id, prompt_version, markdown_content, verification_status)
           VALUES ($1, $2::timestamptz, 'backtest/probe', 'v2.0', $3, 'pending') RETURNING id`,
          [nvda.id, T2.toISOString(), probeMd],
        ),
      ]);
      const [vT1, vT2] = await Promise.all([
        verifyAndFinalizeReport(sandboxPool, { reportId: Number(rptT1.rows[0]!.id) }),
        verifyAndFinalizeReport(sandboxPool, { reportId: Number(rptT2.rows[0]!.id) }),
      ]);
      verifierBlockedAtT1 =
        vT1.blockedSamples.some((b) => b.category === "invalid_citation") && vT1.citationCoverage === 0;
      verifierAllowedAtT2 = vT2.verificationStatus === "passed" && vT2.citationCoverage === 1;
    }

    const assertionFailures: string[] = [];
    if (t1LeakedFinancials !== 0) assertionFailures.push(`t1LeakedFinancials=${t1LeakedFinancials}`);
    if (t2LeakedFinancials !== 0) assertionFailures.push(`t2LeakedFinancials=${t2LeakedFinancials}`);
    if (t1ContainsFy2027Q3) assertionFailures.push("FY2027-Q3 leaked into T1 financials");
    if (!t2ContainsFy2027Q3) assertionFailures.push("FY2027-Q3 missing from T2 financials");
    if (t1LeakedEv !== 0) assertionFailures.push(`t1LeakedEvidence=${t1LeakedEv}`);
    if (t2LeakedEv !== 0) assertionFailures.push(`t2LeakedEvidence=${t2LeakedEv}`);
    if (totalEvCounts.rows[0]!.t2_total <= totalEvCounts.rows[0]!.t1_total) {
      assertionFailures.push("Expected totalDbChunksAtT2 > totalDbChunksAtT1");
    }
    if (t1LeakedPeople !== 0) assertionFailures.push(`t1LeakedPeople=${t1LeakedPeople}`);
    if (t2LeakedPeople !== 0) assertionFailures.push(`t2LeakedPeople=${t2LeakedPeople}`);
    if (t1LeakedSignals !== 0) assertionFailures.push(`t1LeakedSignals=${t1LeakedSignals}`);
    if (t2LeakedSignals !== 0) assertionFailures.push(`t2LeakedSignals=${t2LeakedSignals}`);
    if (sigT2.length <= sigT1.length) assertionFailures.push("Expected signalsCountAtT2 > signalsCountAtT1");
    if (ctxT1LeakedEv !== 0) assertionFailures.push(`contextSnapshotT1Leaked=${ctxT1LeakedEv}`);
    if (ctxT2LeakedEv !== 0) assertionFailures.push(`contextSnapshotT2Leaked=${ctxT2LeakedEv}`);
    if (verifierProbeChunkId === null) assertionFailures.push("No December NVDA chunk found for verifier probe");
    if (!verifierBlockedAtT1) assertionFailures.push("Verifier failed to block December citation at T1");
    if (!verifierAllowedAtT2) assertionFailures.push("Verifier failed to allow December citation at T2");

    const output = {
      generatedAt: new Date().toISOString(),
      sandboxedExecution: true,
      ingestRuns: ingestRuns.rows,
      bySource: bySource.rows,
      byCompany: byCompany.rows,
      weeklySummary,
      weeklyReplay,
      antiLeakageBacktest: {
        ticker: "NVDA",
        T1: T1.toISOString(),
        T2: T2.toISOString(),
        assertionsPassed: assertionFailures.length === 0,
        assertionFailures,
        qtdRevenueRowsAtT1: finT1.metrics.length,
        qtdRevenueRowsAtT2: finT2.metrics.length,
        t1LeakedFinancials,
        t2LeakedFinancials,
        t1ContainsFy2027Q3,
        t2ContainsFy2027Q3,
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
        totalDbChunksAtT1: totalEvCounts.rows[0]!.t1_total,
        totalDbChunksAtT2: totalEvCounts.rows[0]!.t2_total,
        searchedEvidenceSampleAtT1: evT1.length,
        searchedEvidenceSampleAtT2: evT2.length,
        t1LeakedEvidence: t1LeakedEv,
        t2LeakedEvidence: t2LeakedEv,
        peopleCountAtT1: peopleT1.length,
        peopleCountAtT2: peopleT2.length,
        t1LeakedPeople,
        t2LeakedPeople,
        signalsCountAtT1: sigT1.length,
        signalsCountAtT2: sigT2.length,
        t1LeakedSignals,
        t2LeakedSignals,
        contextSnapshotT1Retained: ctxT1.retainedEvidence.length,
        contextSnapshotT2Retained: ctxT2.retainedEvidence.length,
        contextSnapshotT1Leaked: ctxT1LeakedEv,
        contextSnapshotT2Leaked: ctxT2LeakedEv,
        verifierProbeChunkId,
        verifierBlockedAtT1,
        verifierAllowedAtT2,
      },
    };

    const jsonText = `${JSON.stringify(output, null, 2)}\n`;
    const outIdx = process.argv.indexOf("--out");
    if (outIdx !== -1 && process.argv[outIdx + 1]) {
      const outPath = path.resolve(process.cwd(), process.argv[outIdx + 1]!);
      await writeFile(outPath, jsonText, "utf8");
    }
    console.log(jsonText.trimEnd());

    if (assertionFailures.length > 0) {
      throw new Error(`Anti-leakage backtest assertions failed: ${assertionFailures.join("; ")}`);
    }
  } finally {
    await sandboxPool.end();
    if (schemaCreated) {
      try {
        await readPool.query(`DROP SCHEMA IF EXISTS "${tempSchema}" CASCADE`);
      } catch (cleanupErr) {
        console.error(`Failed to drop sandbox schema "${tempSchema}":`, cleanupErr);
        process.exitCode = 1;
      }
    }
    await readPool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
