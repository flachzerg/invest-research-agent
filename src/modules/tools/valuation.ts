import type { DbQueryable } from "../data-engine/storage/pool.js";
import { getCompanyByTicker } from "../data-engine/storage/queries.js";

export interface ValuationScenarioAssumption {
  revenueGrowthRate: number;
  fcfMargin: number;
  evToRevenueMultiple: number;
  evToFcfMultiple: number;
  years?: number;
}

export interface ValuationModelInput {
  company: string;
  baseRevenueMetricId?: number;
  baseEvidenceChunkId?: number;
  baseRevenueOverride?: number;
  annualizeQuarterlyBase?: boolean;
  netCash?: number;
  shareCount?: number;
  cases: {
    bull: ValuationScenarioAssumption;
    base: ValuationScenarioAssumption;
    bear: ValuationScenarioAssumption;
  };
}

export interface ValuationScenarioOutput {
  caseName: "bull" | "base" | "bear";
  years: number;
  assumptions: ValuationScenarioAssumption;
  projectedRevenue: number;
  projectedFcf: number;
  impliedEvByRevenue: number;
  impliedEvByFcf: number;
  blendedEnterpriseValue: number;
  impliedEquityValue: number;
  impliedPricePerShare: number | null;
}

export interface ValuationModelResult {
  company: string;
  asOfDate: string;
  provenance: "db_financial_metric" | "evidence_inferred";
  baseRevenue: number;
  baseRevenueUnit: string;
  baseMetricId: number | null;
  baseMetricPeriod: string | null;
  baseMetricDisclosedAt: string | null;
  baseEvidenceChunkId: number | null;
  annualizedFromQuarter: boolean;
  netCash: number;
  shareCount: number | null;
  scenarios: {
    bull: ValuationScenarioOutput;
    base: ValuationScenarioOutput;
    bear: ValuationScenarioOutput;
  };
}

function assertFiniteRange(name: string, val: number, min: number, max: number): void {
  if (typeof val !== "number" || !Number.isFinite(val) || val < min || val > max) {
    throw new Error(`Invalid valuation parameter "${name}": expected [${min}, ${max}], got ${String(val)}`);
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function computeCase(
  caseName: "bull" | "base" | "bear",
  baseRevenue: number,
  netCash: number,
  shareCount: number | null,
  assumption: ValuationScenarioAssumption,
): ValuationScenarioOutput {
  assertFiniteRange(`${caseName}.revenueGrowthRate`, assumption.revenueGrowthRate, -0.95, 5.0);
  assertFiniteRange(`${caseName}.fcfMargin`, assumption.fcfMargin, -1.0, 0.95);
  assertFiniteRange(`${caseName}.evToRevenueMultiple`, assumption.evToRevenueMultiple, 0.1, 200);
  assertFiniteRange(`${caseName}.evToFcfMultiple`, assumption.evToFcfMultiple, 0.1, 300);

  const years = assumption.years ?? 1;
  assertFiniteRange(`${caseName}.years`, years, 1, 10);

  const projectedRevenue = round2(baseRevenue * (1 + assumption.revenueGrowthRate) ** years);
  const projectedFcf = round2(projectedRevenue * assumption.fcfMargin);
  const impliedEvByRevenue = round2(projectedRevenue * assumption.evToRevenueMultiple);
  const impliedEvByFcf = round2(Math.max(0, projectedFcf * assumption.evToFcfMultiple));
  const blendedEnterpriseValue =
    projectedFcf > 0 ? round2((impliedEvByRevenue + impliedEvByFcf) / 2) : impliedEvByRevenue;
  const impliedEquityValue = round2(blendedEnterpriseValue + netCash);
  const impliedPricePerShare = shareCount && shareCount > 0 ? round2(impliedEquityValue / shareCount) : null;

  return {
    caseName,
    years,
    assumptions: { ...assumption, years },
    projectedRevenue,
    projectedFcf,
    impliedEvByRevenue,
    impliedEvByFcf,
    blendedEnterpriseValue,
    impliedEquityValue,
    impliedPricePerShare,
  };
}

export async function runValuationModel(
  db: DbQueryable,
  asOfDate: Date,
  input: ValuationModelInput,
): Promise<ValuationModelResult> {
  const company = await getCompanyByTicker(db, input.company);
  if (!company) throw new Error(`Unknown company ticker: ${input.company}`);

  const netCash = input.netCash ?? 0;
  if (!Number.isFinite(netCash)) throw new Error("Invalid netCash parameter");
  const shareCount = input.shareCount ?? null;
  if (shareCount !== null && (!Number.isFinite(shareCount) || shareCount <= 0)) {
    throw new Error("Invalid shareCount: expected positive number");
  }

  let baseRevenue: number;
  let baseRevenueUnit = "USD";
  let provenance: "db_financial_metric" | "evidence_inferred";
  let baseMetricId: number | null = null;
  let baseMetricPeriod: string | null = null;
  let baseMetricDisclosedAt: string | null = null;
  let baseEvidenceChunkId: number | null = null;
  let annualizedFromQuarter = false;

  if (company.isPublic) {
    if (!input.baseRevenueMetricId || !Number.isInteger(input.baseRevenueMetricId)) {
      throw new Error(
        `Public company ${company.ticker} valuation requires baseRevenueMetricId referencing a disclosed financial_metrics revenue row.`,
      );
    }
    const res = await db.query<{
      id: string;
      period_type: string;
      fiscal_period: string;
      disclosed_at: string;
      value: string;
      unit: string;
    }>(
      `SELECT id, period_type, fiscal_period, disclosed_at::text AS disclosed_at, value::text AS value, unit
       FROM financial_metrics
       WHERE id = $1 AND company_id = $2 AND metric_name = 'revenue' AND disclosed_at <= $3::timestamptz`,
      [input.baseRevenueMetricId, company.id, asOfDate.toISOString()],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error(
        `financial_metrics id=${input.baseRevenueMetricId} for ${company.ticker} not found on or before as_of_date ${asOfDate.toISOString()}.`,
      );
    }
    const rawVal = Number(row.value);
    if (!Number.isFinite(rawVal) || rawVal <= 0) throw new Error(`Invalid revenue value (${row.value})`);
    annualizedFromQuarter = row.period_type === "QTD" && (input.annualizeQuarterlyBase ?? true);
    baseRevenue = annualizedFromQuarter ? round2(rawVal * 4) : round2(rawVal);
    baseRevenueUnit = row.unit;
    provenance = "db_financial_metric";
    baseMetricId = Number(row.id);
    baseMetricPeriod = `${row.fiscal_period} (${row.period_type})`;
    baseMetricDisclosedAt = new Date(row.disclosed_at).toISOString();
  } else {
    if (!input.baseEvidenceChunkId || !Number.isInteger(input.baseEvidenceChunkId)) {
      throw new Error(`Non-public company ${company.ticker} valuation requires baseEvidenceChunkId.`);
    }
    if (typeof input.baseRevenueOverride !== "number" || !Number.isFinite(input.baseRevenueOverride) || input.baseRevenueOverride <= 0) {
      throw new Error(`Non-public company ${company.ticker} valuation requires positive baseRevenueOverride.`);
    }
    const check = await db.query<{ id: string }>(
      `SELECT ec.id FROM evidence_chunks ec JOIN raw_items r ON r.id = ec.raw_item_id
       WHERE ec.id = $1 AND ec.company_id = $2 AND r.published_at <= $3::timestamptz`,
      [input.baseEvidenceChunkId, company.id, asOfDate.toISOString()],
    );
    if (check.rows.length === 0) {
      throw new Error(
        `evidence_chunks id=${input.baseEvidenceChunkId} for ${company.ticker} not found on or before as_of_date ${asOfDate.toISOString()}.`,
      );
    }
    baseRevenue = round2(input.baseRevenueOverride);
    provenance = "evidence_inferred";
    baseEvidenceChunkId = input.baseEvidenceChunkId;
  }

  return {
    company: company.ticker,
    asOfDate: asOfDate.toISOString(),
    provenance,
    baseRevenue,
    baseRevenueUnit,
    baseMetricId,
    baseMetricPeriod,
    baseMetricDisclosedAt,
    baseEvidenceChunkId,
    annualizedFromQuarter,
    netCash,
    shareCount,
    scenarios: {
      bull: computeCase("bull", baseRevenue, netCash, shareCount, input.cases.bull),
      base: computeCase("base", baseRevenue, netCash, shareCount, input.cases.base),
      bear: computeCase("bear", baseRevenue, netCash, shareCount, input.cases.bear),
    },
  };
}
