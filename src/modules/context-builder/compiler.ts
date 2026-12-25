import type { Pool } from "pg";
import type { CompanyRecord } from "../data-engine/ingestion/types.js";
import {
  getSignals,
  queryFinancialTrends,
  searchEvidence,
  type FinancialQueryResult,
  type SignalRow,
} from "../data-engine/storage/queries.js";
import { MemoryService, type LoadedMemoryBundle } from "../memory/index.js";
import { rankAndDiversifyEvidence, type RankedEvidenceItem } from "./ranker.js";
import { loadPromptTemplate, PROMPT_VERSION } from "./templates.js";

export interface ContextLayerMetrics {
  budgetChars: number;
  totalChars: number;
  systemChars: number;
  memoryChars: number;
  financialChars: number;
  evidenceChars: number;
  prunedCount: number;
}

export interface ContextPackage {
  runId: string;
  company: CompanyRecord;
  asOfDate: string;
  promptVersion: string;
  systemSection: string;
  structureSection: string;
  memorySection: string;
  financialSection: string;
  evidenceSection: string;
  memoryBundle: LoadedMemoryBundle;
  financialSummary: FinancialQueryResult;
  signals: SignalRow[];
  retainedEvidence: RankedEvidenceItem[];
  metrics: ContextLayerMetrics;
}

export interface ContextSnapshotRow {
  id: number;
  runId: string;
  reportId: number | null;
  companyId: number;
  asOfDate: string;
  promptVersion: string;
  budgetChars: number;
  totalChars: number;
  systemChars: number;
  memoryChars: number;
  financialChars: number;
  evidenceChars: number;
  retainedChunks: Array<{
    chunkId: number;
    sourceName: string;
    sourceType: string;
    credibilityTier: number;
    publishedAt: string;
    contextScore: number;
    locationRef: string;
    preview: string;
  }>;
  prunedCount: number;
  layerBreakdown: Record<string, unknown>;
  createdAt: string;
}

export class ContextCompiler {
  private readonly memoryService: MemoryService;

  constructor(private readonly pool: Pool) {
    this.memoryService = new MemoryService(pool);
  }

  async compile(params: {
    runId: string;
    company: CompanyRecord;
    asOfDate: Date;
    budgetChars?: number;
    evidenceLimit?: number;
    promptsDir?: string;
  }): Promise<ContextPackage> {
    const budgetChars = params.budgetChars ?? 80_000;
    const [systemSection, structureSection, memoryBundle, financialSummary, signals, rawEvidence] =
      await Promise.all([
        loadPromptTemplate(
          "system-analyst",
          {
            company_name: params.company.name,
            company_ticker: params.company.ticker,
            as_of_date: params.asOfDate.toISOString(),
          },
          params.promptsDir,
        ),
        loadPromptTemplate("report-structure", {}, params.promptsDir),
        this.memoryService.loadIsolated(params.company.id, params.asOfDate),
        queryFinancialTrends(this.pool, {
          ticker: params.company.ticker,
          asOfDate: params.asOfDate,
          limit: 12,
        }),
        getSignals(this.pool, {
          ticker: params.company.ticker,
          asOfDate: params.asOfDate,
          limit: 8,
        }),
        searchEvidence(this.pool, {
          ticker: params.company.ticker,
          asOfDate: params.asOfDate,
          limit: (params.evidenceLimit ?? 12) * 3,
        }),
      ]);

    const memorySection = this.memoryService.renderMemoryCard(memoryBundle);
    const financialSection = financialSummary.dataGap
      ? `### 结构化财务摘要\n- ${financialSummary.dataGapReason}`
      : "### 结构化财务摘要（最新已披露）\n" +
        financialSummary.metrics
          .slice(0, 8)
          .map(
            (m) =>
              `- [fin:${m.metricId}] ${m.metricName} (${m.fiscalPeriod} ${m.periodType}): ${m.value} ${m.unit}` +
              `${m.yoyPct !== null ? ` | YoY ${m.yoyPct}%` : ""}` +
              `${m.qoqPct !== null ? ` | QoQ ${m.qoqPct}%` : ""} (disclosed ${m.disclosedAt.slice(0, 10)})`,
          )
          .join("\n") +
        (signals.length > 0
          ? "\n\n### 近期变化信号\n" +
            signals
              .slice(0, 5)
              .map((s) => `- [${s.signalType} | Tier ${s.bestCredibilityTier} | conf=${s.confidence}] ${s.whatHappened}`)
              .join("\n")
          : "");

    const { retained, prunedCount } = rankAndDiversifyEvidence(rawEvidence, params.asOfDate, {
      limit: params.evidenceLimit ?? 12,
      credibilityOverrides: memoryBundle.credibilityOverrides,
    });

    const baseChars =
      systemSection.length + structureSection.length + memorySection.length + financialSection.length;
    const remainingBudget = Math.max(1200, budgetChars - baseChars);

    const includedEvidence: RankedEvidenceItem[] = [];
    const evLines: string[] = [];
    let usedEvChars = 0;
    let budgetPruned = prunedCount;

    for (const item of retained) {
      const line = `- [ev:${item.chunkId}] (Tier ${item.credibilityTier}, ${item.sourceName}, ${item.publishedAt.slice(0, 10)}, ${item.locationRef}, score=${item.contextScore}) ${item.quoteText.slice(0, 320)}`;
      if (usedEvChars + line.length + 1 <= remainingBudget) {
        evLines.push(line);
        includedEvidence.push(item);
        usedEvChars += line.length + 1;
      } else {
        budgetPruned += 1;
      }
    }

    const evidenceSection =
      evLines.length > 0
        ? `### 预排序证据包（按可信度 × 时间衰减 × 多源多样性）\n${evLines.join("\n")}`
        : "### 预排序证据包\n- 暂无预加载证据，请调用 `search_evidence` 检索。";

    const systemChars = systemSection.length + structureSection.length;
    const memoryChars = memorySection.length;
    const financialChars = financialSection.length;
    const evidenceChars = evidenceSection.length;

    return {
      runId: params.runId,
      company: params.company,
      asOfDate: params.asOfDate.toISOString(),
      promptVersion: PROMPT_VERSION,
      systemSection,
      structureSection,
      memorySection,
      financialSection,
      evidenceSection,
      memoryBundle,
      financialSummary,
      signals,
      retainedEvidence: includedEvidence,
      metrics: {
        budgetChars,
        totalChars: systemChars + memoryChars + financialChars + evidenceChars,
        systemChars,
        memoryChars,
        financialChars,
        evidenceChars,
        prunedCount: budgetPruned,
      },
    };
  }

  async persistSnapshot(pkg: ContextPackage, reportId: number | null = null): Promise<number> {
    const retainedSummary = pkg.retainedEvidence.map((e) => ({
      chunkId: e.chunkId,
      sourceName: e.sourceName,
      sourceType: e.sourceType,
      credibilityTier: e.credibilityTier,
      publishedAt: e.publishedAt,
      contextScore: e.contextScore,
      locationRef: e.locationRef,
      preview: e.quoteText.slice(0, 180),
    }));

    const res = await this.pool.query<{ id: string }>(
      `INSERT INTO context_snapshots (
         run_id, report_id, company_id, as_of_date, prompt_version,
         budget_chars, total_chars, system_chars, memory_chars, financial_chars, evidence_chars,
         retained_chunks, pruned_count, layer_breakdown
       )
       VALUES ($1::uuid, $2, $3, $4::timestamptz, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14::jsonb)
       RETURNING id`,
      [
        pkg.runId,
        reportId,
        pkg.company.id,
        pkg.asOfDate,
        pkg.promptVersion,
        pkg.metrics.budgetChars,
        pkg.metrics.totalChars,
        pkg.metrics.systemChars,
        pkg.metrics.memoryChars,
        pkg.metrics.financialChars,
        pkg.metrics.evidenceChars,
        JSON.stringify(retainedSummary),
        pkg.metrics.prunedCount,
        JSON.stringify({
          layers: [
            { key: "system", label: "System Instructions", chars: pkg.metrics.systemChars },
            { key: "memory", label: "Memory Card", chars: pkg.metrics.memoryChars },
            { key: "financial", label: "Financial Summary", chars: pkg.metrics.financialChars },
            { key: "evidence", label: "Ranked Evidence Pool", chars: pkg.metrics.evidenceChars },
          ],
          signalCount: pkg.signals.length,
          episodicCount: pkg.memoryBundle.episodic.length,
          semanticCount: pkg.memoryBundle.semantic.length,
        }),
      ],
    );
    return Number(res.rows[0]!.id);
  }

  async attachReportId(runId: string, reportId: number): Promise<void> {
    await this.pool.query(
      "UPDATE context_snapshots SET report_id = $1 WHERE run_id = $2::uuid AND report_id IS NULL",
      [reportId, runId],
    );
  }

  async getLatestSnapshot(companyId: number, asOfDate: Date): Promise<ContextSnapshotRow | null> {
    const res = await this.pool.query<{
      id: string;
      run_id: string;
      report_id: string | null;
      company_id: string;
      as_of_date: string;
      prompt_version: string;
      budget_chars: number;
      total_chars: number;
      system_chars: number;
      memory_chars: number;
      financial_chars: number;
      evidence_chars: number;
      retained_chunks: ContextSnapshotRow["retainedChunks"];
      pruned_count: number;
      layer_breakdown: Record<string, unknown>;
      created_at: string;
    }>(
      `SELECT id, run_id::text, report_id, company_id, as_of_date::text, prompt_version,
              budget_chars, total_chars, system_chars, memory_chars, financial_chars, evidence_chars,
              retained_chunks, pruned_count, layer_breakdown, created_at::text
       FROM context_snapshots
       WHERE company_id = $1 AND as_of_date <= $2::timestamptz
       ORDER BY id DESC
       LIMIT 1`,
      [companyId, asOfDate.toISOString()],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: Number(r.id),
      runId: r.run_id,
      reportId: r.report_id ? Number(r.report_id) : null,
      companyId: Number(r.company_id),
      asOfDate: new Date(r.as_of_date).toISOString(),
      promptVersion: r.prompt_version,
      budgetChars: r.budget_chars,
      totalChars: r.total_chars,
      systemChars: r.system_chars,
      memoryChars: r.memory_chars,
      financialChars: r.financial_chars,
      evidenceChars: r.evidence_chars,
      retainedChunks: Array.isArray(r.retained_chunks) ? r.retained_chunks : [],
      prunedCount: r.pruned_count,
      layerBreakdown: r.layer_breakdown ?? {},
      createdAt: new Date(r.created_at).toISOString(),
    };
  }
}
