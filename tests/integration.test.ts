import os from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { runIngestion } from "../src/modules/data-engine/ingestion/runner.js";
import type { SourceAdapter } from "../src/modules/data-engine/ingestion/types.js";
import { detectSignals } from "../src/modules/data-engine/signals/detector.js";
import { runMigrations } from "../src/modules/data-engine/storage/migrate.js";
import { getCompanyByTicker, queryFinancialTrends } from "../src/modules/data-engine/storage/queries.js";
import { runValuationModel } from "../src/modules/tools/valuation.js";
import { verifyAndFinalizeReport } from "../src/modules/verifier/verifier.js";
import { createConfiguredModelRuntime } from "../src/runtime/pi/provider.js";
import { runResearchSession } from "../src/runtime/pi/session-runner.js";
import { createAssistantMessageEventStream, type AssistantMessage, type Model, type Api } from "@earendil-works/pi-ai";

const SCHEMA = `test_integ_${Date.now()}`;
const cfg = loadConfig();

function buildSandboxedDatabaseUrl(baseUrl: string, schemaName: string): string {
  const parsed = new URL(baseUrl);
  const existing = (parsed.searchParams.get("options") ?? "")
    .replace(/(?:^|\s)-c\s+search_path=\S+/gi, "")
    .replace(/(?:^|\s)--search_path=\S+/gi, "")
    .trim();
  parsed.searchParams.set(
    "options",
    existing ? `${existing} -c search_path=${schemaName},public` : `-c search_path=${schemaName},public`,
  );
  return parsed.toString();
}

describe("PostgreSQL + Pi Headless Runtime Integration", () => {
  const adminPool = new Pool({ connectionString: cfg.databaseUrl });
  const pool = new Pool({
    connectionString: buildSandboxedDatabaseUrl(cfg.databaseUrl, SCHEMA),
  });

  beforeAll(async () => {
    await adminPool.query(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA}"`);
    const cur = await pool.query<{ s: string }>("SELECT current_schema() AS s");
    if (cur.rows[0]?.s !== SCHEMA) {
      throw new Error(`Expected test schema "${SCHEMA}", got "${cur.rows[0]?.s}"`);
    }
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
    await adminPool.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await adminPool.end();
  });

  it("idempotently migrates all 14 tables and seeds 6 companies", async () => {
    const tables = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
      [SCHEMA],
    );
    const names = new Set(tables.rows.map((r) => r.table_name));
    for (const expected of [
      "companies",
      "sources",
      "raw_items",
      "evidence_chunks",
      "financial_metrics",
      "people_timeline",
      "signals",
      "reports",
      "verification_logs",
      "ingest_runs",
      "tool_traces",
      "episodic_memory",
      "semantic_memory",
      "context_snapshots",
    ]) {
      expect(names.has(expected)).toBe(true);
    }
    const nvda = await getCompanyByTicker(pool, "NVDA");
    const openai = await getCompanyByTicker(pool, "OPENAI");
    expect(nvda?.isPublic).toBe(true);
    expect(openai?.isPublic).toBe(false);
  });

  it("runs idempotent ingestion with fault isolation, SQL trends, valuation, and Pi noTools=builtin", async () => {
    const mockRssAdapter: SourceAdapter = {
      sourceType: "rss",
      name: "Mock RSS Adapter",
      async fetch(ctx) {
        const rssSource = ctx.sources.find((s) => s.sourceType === "rss")!;
        return {
          rawItems: [
            {
              sourceId: rssSource.id,
              sourceType: "rss",
              externalId: "test-nvda-blog-1",
              contentHash: "test-hash-nvda-blog-1",
              eventClusterId: "cluster-nvda-blackwell-1",
              url: "https://blogs.nvidia.com/test-blackwell-ramp",
              title: "NVIDIA Blackwell Production Ramp Update",
              author: "NVIDIA Editorial",
              publishedAt: "2025-11-10T10:00:00.000Z",
              bodyText:
                "NVIDIA confirmed Blackwell architecture shipments accelerated across hyperscale cloud customers with strong rack-scale demand.",
              locatorPrefix: "rss",
              companyTickersHint: ["NVDA"],
              metadata: {},
            },
          ],
          financialMetrics: [
            {
              companyTicker: "NVDA",
              metricName: "revenue",
              periodType: "QTD",
              fiscalPeriod: "2025-Q3",
              periodStart: "2025-08-01",
              periodEnd: "2025-10-31",
              filedDate: "2025-11-20",
              acceptedAt: "2025-11-20T21:00:00.000Z",
              disclosedAt: "2025-11-20T21:00:00.000Z",
              value: 35_082_000_000,
              unit: "USD",
              xbrlTag: "Revenues",
              frame: "CY2025Q3",
              filingType: "10-Q",
              accessionNo: "0001045810-25-999001",
              isAmended: false,
              sourceUrl: "https://www.sec.gov/test-10q",
            },
            {
              companyTicker: "NVDA",
              metricName: "revenue",
              periodType: "QTD",
              fiscalPeriod: "2024-Q3",
              periodStart: "2024-08-01",
              periodEnd: "2024-10-31",
              filedDate: "2024-11-20",
              acceptedAt: "2024-11-20T21:00:00.000Z",
              disclosedAt: "2024-11-20T21:00:00.000Z",
              value: 18_120_000_000,
              unit: "USD",
              xbrlTag: "Revenues",
              frame: "CY2024Q3",
              filingType: "10-Q",
              accessionNo: "0001045810-24-999001",
              isAmended: false,
              sourceUrl: "https://www.sec.gov/test-10q-prior",
            },
          ],
          peopleEvents: [
            {
              companyTicker: "NVDA",
              personName: "Test VP Engineering",
              role: "VP AI Systems",
              changeType: "joined",
              eventDate: "2025-11-05",
              disclosedAt: "2025-11-10T10:00:00.000Z",
              evidenceTier: 1,
              status: "confirmed",
              summary: "Joined to lead Blackwell systems software",
              sourceUrl: "https://blogs.nvidia.com/test-blackwell-ramp",
            },
          ],
          errors: [],
        };
      },
    };

    const failingHnAdapter: SourceAdapter = {
      sourceType: "hacker_news",
      name: "Failing HN Adapter",
      async fetch() {
        throw new Error("Simulated transient HN outage");
      },
    };

    const first = await runIngestion(pool, {
      tickers: ["NVDA"],
      sourceTypes: ["rss", "hacker_news"],
      adapters: [mockRssAdapter, failingHnAdapter],
    });
    expect(first.status).toBe("partial_success");
    expect(first.errors.length).toBeGreaterThan(0);
    expect(first.financialMetricsUpserted).toBeGreaterThanOrEqual(2);

    const second = await runIngestion(pool, {
      tickers: ["NVDA"],
      sourceTypes: ["rss"],
      adapters: [mockRssAdapter],
    });
    expect(second.itemsInserted).toBe(0);
    expect(second.itemsDeduped).toBeGreaterThanOrEqual(1);

    // SQL trends check
    const cutoff = new Date("2025-12-01T00:00:00Z");
    const trends = await queryFinancialTrends(pool, { ticker: "NVDA", asOfDate: cutoff, periodType: "QTD" });
    const q3 = trends.metrics.find((m) => m.fiscalPeriod === "2025-Q3");
    expect(q3).toBeDefined();
    expect(q3!.yoyPct).toBeCloseTo(93.61, 1);

    // DB-grounded valuation check
    const val = await runValuationModel(pool, cutoff, {
      company: "NVDA",
      baseRevenueMetricId: q3!.metricId,
      cases: {
        bull: { revenueGrowthRate: 0.4, fcfMargin: 0.45, evToRevenueMultiple: 16, evToFcfMultiple: 35, years: 1 },
        base: { revenueGrowthRate: 0.25, fcfMargin: 0.4, evToRevenueMultiple: 12, evToFcfMultiple: 28, years: 1 },
        bear: { revenueGrowthRate: 0.1, fcfMargin: 0.35, evToRevenueMultiple: 8, evToFcfMultiple: 20, years: 1 },
      },
    });
    expect(val.baseRevenue).toBe(35_082_000_000 * 4);
    expect(val.scenarios.bull.blendedEnterpriseValue).toBeGreaterThan(val.scenarios.bear.blendedEnterpriseValue);

    // Signal detection
    const signals = await detectSignals(pool, { ticker: "NVDA", asOfDate: cutoff });
    expect(signals.some((s) => s.signalType === "people_org_change")).toBe(true);

    // Find chunk id for mock LLM response
    const chunkRow = await pool.query<{ id: string }>(
      `SELECT ec.id FROM evidence_chunks ec JOIN raw_items r ON r.id = ec.raw_item_id WHERE r.external_id = 'test-nvda-blog-1' LIMIT 1`,
    );
    const chunkId = Number(chunkRow.rows[0]!.id);

    // Mock Pi ModelRuntime with a custom streamSimple provider exercising a future-date blocked tool call + valid report
    const { modelRuntime } = await createConfiguredModelRuntime(
      { ...cfg, llmProvider: "mock-test-provider", llmModel: "mock-v1" },
      { requireApiKey: false },
    );
    let callIdx = 0;
    modelRuntime.registerProvider("mock-test-provider", {
      name: "Mock Test Provider",
      apiKey: "mock-key",
      api: "openai-completions",
      baseUrl: "http://localhost/mock",
      models: [
        {
          id: "mock-v1",
          name: "mock-v1",
          api: "openai-completions",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 32000,
          maxTokens: 4096,
        },
      ],
      streamSimple(model: Model<Api>) {
        const stream = createAssistantMessageEventStream();
        callIdx += 1;
        const turn = callIdx;
        queueMicrotask(() => {
          if (turn === 1) {
            // Attempt future as_of_date -> must be blocked by temporal-guardrail extension!
            const msg: AssistantMessage = {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  id: "tc_future_1",
                  name: "query_financials",
                  arguments: { company: "NVDA", as_of_date: "2026-06-01T00:00:00Z" },
                },
              ],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              stopReason: "toolUse",
              timestamp: Date.now(),
            };
            stream.push({ type: "done", reason: "toolUse", message: msg });
          } else {
            const reportBody = [
              "## 1. 核心投资判断与摘要",
              `- [事实-官方披露] NVIDIA 2025-Q3 季度营收为 $35.08B，同比增长 93.61% [fin:${q3!.metricId}]。`,
              "## 2. 基本面与财务趋势",
              `- [事实-官方披露] 官方博客指出 "NVIDIA confirmed Blackwell architecture shipments accelerated" [ev:${chunkId}]。`,
              "## 3. 估值与风险",
              "- 暂无足够证据评估长期竞争格局变化，需持续跟踪。",
            ].join("\n");
            const msg: AssistantMessage = {
              role: "assistant",
              content: [{ type: "text", text: reportBody }],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: { input: 10, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 60, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              stopReason: "stop",
              timestamp: Date.now(),
            };
            stream.push({ type: "done", reason: "stop", message: msg });
          }
          stream.end();
        });
        return stream;
      },
    });

    const mockModel = modelRuntime.getModel("mock-test-provider", "mock-v1")!;
    const blockedEvents: string[] = [];

    const sessionRes = await runResearchSession({
      pool,
      config: cfg,
      ticker: "NVDA",
      asOfDate: cutoff,
      mode: "report",
      outputPath: path.join(os.tmpdir(), "invest-research-test-nvda.md"),
      modelRuntimeOverride: { modelRuntime, model: mockModel },
      onEvent: (evt) => {
        if (evt.type === "guardrail_block") blockedEvents.push(String(evt.data.toolName));
      },
    });
    modelRuntime.dispose();

    // 1. Coding tools excluded; 6 research tools active
    expect(sessionRes.activeTools).not.toContain("bash");
    expect(sessionRes.activeTools).not.toContain("read");
    expect(sessionRes.activeTools).not.toContain("write");
    expect(sessionRes.activeTools).not.toContain("edit");
    expect(sessionRes.activeTools).toEqual(
      expect.arrayContaining([
        "query_financials",
        "search_evidence",
        "get_people_changes",
        "get_signals",
        "verify_quote",
        "run_valuation_model",
      ]),
    );

    // 2. Temporal guardrail blocked future date & persisted trace
    expect(blockedEvents).toContain("query_financials");
    const traceRes = await pool.query<{ blocked_reason: string | null }>(
      "SELECT blocked_reason FROM tool_traces WHERE run_id = $1::uuid",
      [sessionRes.runId],
    );
    expect(traceRes.rows.some((r) => r.blocked_reason?.includes("Temporal guardrail blocked"))).toBe(true);

    // 3. Context snapshot persisted
    expect(sessionRes.snapshotId).toBeGreaterThan(0);

    // 4. Verifier passed quotes & numbers & appended self-audit table
    expect(sessionRes.verification).not.toBeNull();
    expect(sessionRes.verification!.quotePassRate).toBe(1);
    expect(sessionRes.verification!.citationCoverage).toBe(1);
    expect(sessionRes.markdown).toContain("## 幻觉自查统计");
    expect(sessionRes.markdown).toContain("## 证据附录");

    // 5. DB reports.report_path MUST never store a machine-specific absolute filesystem path
    const persistedPathRow = await pool.query<{ report_path: string | null }>(
      "SELECT report_path FROM reports WHERE id = $1",
      [sessionRes.reportId!],
    );
    expect(persistedPathRow.rows[0]!.report_path).toBeNull();

    // Workspace-internal absolute outputPath must normalize to portable POSIX relative path in DB
    const relOutPath = path.join(process.cwd(), "reports", ".tmp-verify-path-test.md");
    const relVerified = await verifyAndFinalizeReport(pool, {
      reportId: sessionRes.reportId!,
      outputPath: relOutPath,
    });
    expect(relVerified.reportPath).toBe("reports/.tmp-verify-path-test.md");
    const relPathRow = await pool.query<{ report_path: string | null }>(
      "SELECT report_path FROM reports WHERE id = $1",
      [sessionRes.reportId!],
    );
    expect(relPathRow.rows[0]!.report_path).toBe("reports/.tmp-verify-path-test.md");
    const { unlink } = await import("node:fs/promises");
    await unlink(relOutPath).catch(() => {});

    // Re-verify idempotently with external tmp outputPath must NOT overwrite portable DB path
    const reVerified = await verifyAndFinalizeReport(pool, {
      reportId: sessionRes.reportId!,
      outputPath: path.join(os.tmpdir(), "invest-research-test-nvda-reverify.md"),
    });
    expect(reVerified.quotePassRate).toBe(1);
    const preservedPathRow = await pool.query<{ report_path: string | null }>(
      "SELECT report_path FROM reports WHERE id = $1",
      [sessionRes.reportId!],
    );
    expect(preservedPathRow.rows[0]!.report_path).toBe("reports/.tmp-verify-path-test.md");

    // Empty AND abstain-only reports MUST fail verification (never 0/0 = 100% passed)
    for (const [label, body] of [
      ["empty", ""],
      ["abstain-only", "## 1. 摘要\n- 数据不足/未知。"],
    ] as const) {
      const rpt = await pool.query<{ id: string }>(
        `INSERT INTO reports (company_id, as_of_date, model_id, prompt_version, markdown_content, verification_status)
         VALUES ((SELECT id FROM companies WHERE ticker = 'NVDA'), $1::timestamptz, $2, 'v2.0', $3, 'pending')
         RETURNING id`,
        [cutoff.toISOString(), `test/${label}`, body],
      );
      const v = await verifyAndFinalizeReport(pool, { reportId: Number(rpt.rows[0]!.id) });
      expect(v.verificationStatus).toBe("failed");
      expect(v.citationCoverage).toBe(0);
      expect(v.blockedSamples.some((b) => b.category === "empty_report")).toBe(true);
    }

    // Multi-turn session whose final assistant turn is blank MUST fail (never falling back to earlier assistant text)
    const { modelRuntime: blankRt } = await createConfiguredModelRuntime(
      { ...cfg, llmProvider: "mock-blank-provider", llmModel: "mock-blank" },
      { requireApiKey: false },
    );
    let blankTurn = 0;
    blankRt.registerProvider("mock-blank-provider", {
      name: "Mock Blank Final Turn",
      apiKey: "mock-key",
      api: "openai-completions",
      baseUrl: "http://localhost/mock",
      models: [
        {
          id: "mock-blank",
          name: "mock-blank",
          api: "openai-completions",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 32000,
          maxTokens: 4096,
        },
      ],
      streamSimple(model: Model<Api>) {
        const stream = createAssistantMessageEventStream();
        blankTurn += 1;
        const turn = blankTurn;
        queueMicrotask(() => {
          if (turn === 1) {
            stream.push({
              type: "done",
              reason: "toolUse",
              message: {
                role: "assistant",
                content: [
                  { type: "text", text: "Earlier intermediate reasoning draft that must NOT become final report." },
                  { type: "toolCall", id: "tc_blank_1", name: "get_signals", arguments: { company: "NVDA" } },
                ],
                api: model.api,
                provider: model.provider,
                model: model.id,
                usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
                stopReason: "toolUse",
                timestamp: Date.now(),
              },
            });
          } else {
            stream.push({
              type: "done",
              reason: "stop",
              message: {
                role: "assistant",
                content: [{ type: "text", text: "   " }],
                api: model.api,
                provider: model.provider,
                model: model.id,
                usage: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 5, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
                stopReason: "stop",
                timestamp: Date.now(),
              },
            });
          }
          stream.end();
        });
        return stream;
      },
    });
    const blankModel = blankRt.getModel("mock-blank-provider", "mock-blank")!;
    await expect(
      runResearchSession({
        pool,
        config: cfg,
        ticker: "NVDA",
        asOfDate: cutoff,
        mode: "report",
        modelRuntimeOverride: { modelRuntime: blankRt, model: blankModel },
      }),
    ).rejects.toThrow(/empty final response/i);
    blankRt.dispose();

    // Provider error stopReason MUST reject cleanly without persisting a report
    const { modelRuntime: errRt } = await createConfiguredModelRuntime(
      { ...cfg, llmProvider: "mock-err-provider", llmModel: "mock-err" },
      { requireApiKey: false },
    );
    errRt.registerProvider("mock-err-provider", {
      name: "Mock Error Provider",
      apiKey: "mock-key",
      api: "openai-completions",
      baseUrl: "http://localhost/mock",
      models: [
        {
          id: "mock-err",
          name: "mock-err",
          api: "openai-completions",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 32000,
          maxTokens: 4096,
        },
      ],
      streamSimple(model: Model<Api>) {
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          stream.push({
            type: "error",
            reason: "error",
            error: {
              role: "assistant",
              content: [],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              stopReason: "error",
              errorMessage: "Simulated 400 provider error",
              timestamp: Date.now(),
            },
          });
          stream.end();
        });
        return stream;
      },
    });
    const errModel = errRt.getModel("mock-err-provider", "mock-err")!;
    await expect(
      runResearchSession({
        pool,
        config: cfg,
        ticker: "NVDA",
        asOfDate: cutoff,
        mode: "report",
        modelRuntimeOverride: { modelRuntime: errRt, model: errModel },
      }),
    ).rejects.toThrow(/Simulated 400 provider error/i);
    errRt.dispose();
  });
});
