import type { Pool } from "pg";
import { parseUtcTimestamp } from "../../config.js";
import { rankAndDiversifyEvidence } from "../context-builder/ranker.js";
import {
  getPeopleChanges,
  getSignals,
  queryFinancialTrends,
  searchEvidence,
  verifyQuoteInChunk,
} from "../data-engine/storage/queries.js";
import type { LoadedMemoryBundle } from "../memory/index.js";
import type { TemporalGuardrailService } from "./guardrails.js";
import { runValuationModel, type ValuationScenarioAssumption } from "./valuation.js";

export interface DomainToolExecutionResult {
  effectiveArgs: Record<string, unknown>;
  text: string;
  structuredOutput: unknown;
}

export interface DomainToolDescriptor {
  name: string;
  label: string;
  promptSnippet: string;
  description: string;
  jsonSchema: Record<string, unknown>;
  run(toolCallId: string, rawArgs: Record<string, unknown>): Promise<DomainToolExecutionResult>;
}

function clampTemporalArg(raw: unknown, cutoff: Date, mode: "as_of" | "since"): string {
  if (typeof raw !== "string" || raw.trim().length === 0) return cutoff.toISOString();
  const parsed = parseUtcTimestamp(raw, mode);
  return parsed.getTime() > cutoff.getTime() ? cutoff.toISOString() : parsed.toISOString();
}

const VALUATION_CASE_SCHEMA = {
  type: "object",
  required: ["revenue_growth_rate", "fcf_margin", "ev_to_revenue_multiple", "ev_to_fcf_multiple"],
  properties: {
    revenue_growth_rate: { type: "number", description: "Annual revenue growth rate as decimal (e.g., 0.30)" },
    fcf_margin: { type: "number", description: "FCF margin as decimal (e.g., 0.42)" },
    ev_to_revenue_multiple: { type: "number", description: "Target EV/Revenue multiple" },
    ev_to_fcf_multiple: { type: "number", description: "Target EV/FCF multiple" },
    years: { type: "integer", description: "Projection horizon in years (1..10, default 1)" },
  },
};

/**
 * Six framework-independent deterministic research tools (zero pi-* imports).
 */
export function createDomainTools(params: {
  pool: Pool;
  defaultTicker: string;
  asOfDate: Date;
  guardrails: TemporalGuardrailService;
  memory: LoadedMemoryBundle;
}): DomainToolDescriptor[] {
  const { pool, defaultTicker, asOfDate, guardrails, memory } = params;

  const wrap = (
    desc: Omit<DomainToolDescriptor, "run">,
    handler: (raw: Record<string, unknown>) => Promise<DomainToolExecutionResult>,
  ): DomainToolDescriptor => ({
    ...desc,
    run: async (toolCallId, raw) => {
      const res = await handler(raw);
      guardrails.recordEffective(toolCallId, res.effectiveArgs, res.structuredOutput);
      return res;
    },
  });

  return [
    wrap(
      {
        name: "query_financials",
        label: "Query Financials",
        promptSnippet: "Query SQL-computed structured financial metrics and YoY/QoQ trends (disclosed_at <= as_of_date)",
        description:
          "Read structured financial metrics and SQL-computed YoY/QoQ trends from PostgreSQL filtered by disclosed_at <= as_of_date. Returns metricId for [fin:<id>] citations.",
        jsonSchema: {
          type: "object",
          properties: {
            company: { type: "string", description: `Company ticker (default: ${defaultTicker})` },
            metrics: { type: "array", items: { type: "string" }, description: "Optional metric filter" },
            period_type: { type: "string", description: "Optional period type: FY, QTD, YTD, ALL" },
            as_of_date: { type: "string", description: "Optional ISO-8601 UTC cutoff" },
            limit: { type: "integer", description: "Max rows (default 30)" },
          },
        },
      },
      async (raw) => {
        const eff = {
          company: String(raw.company ?? defaultTicker).toUpperCase(),
          metrics: Array.isArray(raw.metrics) ? raw.metrics.map(String) : undefined,
          period_type: String(raw.period_type ?? "ALL").toUpperCase(),
          as_of_date: clampTemporalArg(raw.as_of_date, asOfDate, "as_of"),
          limit: raw.limit !== undefined ? Number(raw.limit) : 30,
        };
        const periodType = (["FY", "QTD", "YTD", "ALL"].includes(eff.period_type) ? eff.period_type : "ALL") as
          | "FY"
          | "QTD"
          | "YTD"
          | "ALL";
        const result = await queryFinancialTrends(pool, {
          ticker: eff.company,
          metrics: eff.metrics,
          periodType,
          asOfDate: new Date(eff.as_of_date),
          limit: eff.limit,
        });
        return { effectiveArgs: eff, text: JSON.stringify(result), structuredOutput: result };
      },
    ),

    wrap(
      {
        name: "search_evidence",
        label: "Search Evidence",
        promptSnippet: "Search PostgreSQL evidence chunks ranked by credibility, recency, and diversity",
        description:
          "Search ingested evidence chunks filtered by published_at <= as_of_date and ranked by credibility tier, time decay, and source diversity. Returns chunkId for [ev:<id>] citations.",
        jsonSchema: {
          type: "object",
          properties: {
            company: { type: "string", description: `Company ticker (default: ${defaultTicker})` },
            topic: { type: "string", description: "Optional topic tag" },
            query: { type: "string", description: "Optional search keywords" },
            source_types: { type: "array", items: { type: "string" }, description: "Optional source type filter" },
            since: { type: "string", description: "Optional ISO-8601 start timestamp" },
            until: { type: "string", description: "Optional ISO-8601 end timestamp" },
            limit: { type: "integer", description: "Max chunks (default 14)" },
          },
        },
      },
      async (raw) => {
        const eff = {
          company: String(raw.company ?? defaultTicker).toUpperCase(),
          topic: typeof raw.topic === "string" ? raw.topic : undefined,
          query: typeof raw.query === "string" ? raw.query : undefined,
          source_types: Array.isArray(raw.source_types) ? raw.source_types.map(String) : undefined,
          since: typeof raw.since === "string" ? parseUtcTimestamp(raw.since, "since").toISOString() : undefined,
          until: clampTemporalArg(raw.until, asOfDate, "as_of"),
          limit: Math.min(Math.max(raw.limit !== undefined ? Number(raw.limit) : 14, 1), 30),
        };
        const cutoff = new Date(eff.until);
        const rows = await searchEvidence(pool, {
          ticker: eff.company,
          topic: eff.topic,
          query: eff.query,
          sourceTypes: eff.source_types,
          since: eff.since ? new Date(eff.since) : undefined,
          until: cutoff,
          asOfDate: cutoff,
          limit: eff.limit * 2,
        });
        const { retained } = rankAndDiversifyEvidence(rows, cutoff, {
          limit: eff.limit,
          credibilityOverrides: memory.credibilityOverrides,
        });
        const payload = { company: eff.company, asOfDate: eff.until, count: retained.length, evidence: retained };
        return { effectiveArgs: eff, text: JSON.stringify(payload), structuredOutput: payload };
      },
    ),

    wrap(
      {
        name: "get_people_changes",
        label: "Get People Changes",
        promptSnippet: "Query executive and key researcher timeline changes (disclosed_at <= as_of_date)",
        description: "Retrieve structured executive, director, and researcher timeline changes with evidence tiers (1..4).",
        jsonSchema: {
          type: "object",
          properties: {
            company: { type: "string", description: `Company ticker (default: ${defaultTicker})` },
            since: { type: "string", description: "Optional ISO-8601 start timestamp" },
            until: { type: "string", description: "Optional ISO-8601 end timestamp" },
            limit: { type: "integer", description: "Max entries (default 20)" },
          },
        },
      },
      async (raw) => {
        const eff = {
          company: String(raw.company ?? defaultTicker).toUpperCase(),
          since: typeof raw.since === "string" ? parseUtcTimestamp(raw.since, "since").toISOString() : undefined,
          until: clampTemporalArg(raw.until, asOfDate, "as_of"),
          limit: raw.limit !== undefined ? Number(raw.limit) : 20,
        };
        const cutoff = new Date(eff.until);
        const changes = await getPeopleChanges(pool, {
          ticker: eff.company,
          since: eff.since ? new Date(eff.since) : undefined,
          until: cutoff,
          asOfDate: cutoff,
          limit: eff.limit,
        });
        const payload = { company: eff.company, asOfDate: eff.until, count: changes.length, changes };
        return { effectiveArgs: eff, text: JSON.stringify(payload), structuredOutput: payload };
      },
    ),

    wrap(
      {
        name: "get_signals",
        label: "Get Signals",
        promptSnippet: "Fetch cross-source change signals with confidence and counter-evidence",
        description: "Fetch structured change signals strictly filtered by as_of_date with verified evidence references.",
        jsonSchema: {
          type: "object",
          properties: {
            company: { type: "string", description: `Company ticker (default: ${defaultTicker})` },
            since: { type: "string", description: "Optional ISO-8601 earliest event window end" },
            as_of_date: { type: "string", description: "Optional ISO-8601 cutoff" },
            min_confidence: { type: "number", description: "Min confidence 0..1 (default 0)" },
            limit: { type: "integer", description: "Max signals (default 15)" },
          },
        },
      },
      async (raw) => {
        const eff = {
          company: String(raw.company ?? defaultTicker).toUpperCase(),
          since: typeof raw.since === "string" ? parseUtcTimestamp(raw.since, "since").toISOString() : undefined,
          as_of_date: clampTemporalArg(raw.as_of_date, asOfDate, "as_of"),
          min_confidence: raw.min_confidence !== undefined ? Number(raw.min_confidence) : 0,
          limit: raw.limit !== undefined ? Number(raw.limit) : 15,
        };
        const signals = await getSignals(pool, {
          ticker: eff.company,
          since: eff.since ? new Date(eff.since) : undefined,
          asOfDate: new Date(eff.as_of_date),
          minConfidence: eff.min_confidence,
          limit: eff.limit,
        });
        const payload = { company: eff.company, asOfDate: eff.as_of_date, count: signals.length, signals };
        return { effectiveArgs: eff, text: JSON.stringify(payload), structuredOutput: payload };
      },
    ),

    wrap(
      {
        name: "verify_quote",
        label: "Verify Quote",
        promptSnippet: "Verify verbatim quote existence inside a cited evidence chunk [char_start, char_end)",
        description: "Programmatically verify that quote_text exists verbatim inside chunk_id after Unicode whitespace normalization.",
        jsonSchema: {
          type: "object",
          required: ["quote_text", "chunk_id"],
          properties: {
            quote_text: { type: "string", description: "Exact quote string to check" },
            chunk_id: { type: "integer", description: "Evidence chunk ID" },
          },
        },
      },
      async (raw) => {
        const eff = {
          quote_text: String(raw.quote_text ?? ""),
          chunk_id: Number(raw.chunk_id),
          as_of_date: asOfDate.toISOString(),
        };
        const result = await verifyQuoteInChunk(pool, {
          chunkId: eff.chunk_id,
          quoteText: eff.quote_text,
          asOfDate,
        });
        return { effectiveArgs: eff, text: JSON.stringify(result), structuredOutput: result };
      },
    ),

    wrap(
      {
        name: "run_valuation_model",
        label: "Run Valuation Model",
        promptSnippet: "Compute deterministic Bull/Base/Bear valuation grounded in DB financial_metrics or evidence_chunks",
        description:
          "Deterministically calculate bull, base, and bear valuation scenarios. Public companies pass base_revenue_metric_id from query_financials; non-public companies pass base_evidence_chunk_id + base_revenue_override.",
        jsonSchema: {
          type: "object",
          required: ["cases"],
          properties: {
            company: { type: "string", description: `Company ticker (default: ${defaultTicker})` },
            base_revenue_metric_id: { type: "integer", description: "Public company revenue financial_metrics.id" },
            base_evidence_chunk_id: { type: "integer", description: "Non-public company evidence_chunks.id" },
            base_revenue_override: { type: "number", description: "Non-public revenue in USD" },
            annualize_quarterly_base: { type: "boolean", description: "Annualize QTD x4 (default true)" },
            net_cash: { type: "number", description: "Net cash in USD (default 0)" },
            share_count: { type: "number", description: "Optional diluted shares" },
            cases: {
              type: "object",
              required: ["bull", "base", "bear"],
              properties: {
                bull: VALUATION_CASE_SCHEMA,
                base: VALUATION_CASE_SCHEMA,
                bear: VALUATION_CASE_SCHEMA,
              },
            },
          },
        },
      },
      async (raw) => {
        const eff = {
          company: String(raw.company ?? defaultTicker).toUpperCase(),
          as_of_date: asOfDate.toISOString(),
          base_revenue_metric_id: raw.base_revenue_metric_id !== undefined ? Number(raw.base_revenue_metric_id) : undefined,
          base_evidence_chunk_id: raw.base_evidence_chunk_id !== undefined ? Number(raw.base_evidence_chunk_id) : undefined,
          base_revenue_override: raw.base_revenue_override !== undefined ? Number(raw.base_revenue_override) : undefined,
          annualize_quarterly_base: raw.annualize_quarterly_base !== undefined ? Boolean(raw.annualize_quarterly_base) : true,
          net_cash: raw.net_cash !== undefined ? Number(raw.net_cash) : 0,
          share_count: raw.share_count !== undefined ? Number(raw.share_count) : undefined,
          cases: raw.cases,
        };
        const mapCase = (c: Record<string, unknown>): ValuationScenarioAssumption => ({
          revenueGrowthRate: Number(c.revenue_growth_rate),
          fcfMargin: Number(c.fcf_margin),
          evToRevenueMultiple: Number(c.ev_to_revenue_multiple),
          evToFcfMultiple: Number(c.ev_to_fcf_multiple),
          years: c.years !== undefined ? Number(c.years) : 1,
        });
        const rawCases = raw.cases as { bull: Record<string, unknown>; base: Record<string, unknown>; bear: Record<string, unknown> };
        const result = await runValuationModel(pool, asOfDate, {
          company: eff.company,
          baseRevenueMetricId: eff.base_revenue_metric_id,
          baseEvidenceChunkId: eff.base_evidence_chunk_id,
          baseRevenueOverride: eff.base_revenue_override,
          annualizeQuarterlyBase: eff.annualize_quarterly_base,
          netCash: eff.net_cash,
          shareCount: eff.share_count,
          cases: {
            bull: mapCase(rawCases.bull),
            base: mapCase(rawCases.base),
            bear: mapCase(rawCases.bear),
          },
        });
        return { effectiveArgs: eff, text: JSON.stringify(result), structuredOutput: result };
      },
    ),
  ];
}
