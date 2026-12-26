import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { computeContentHash } from "../chunker.js";
import { fetchWithRetry, HostRateLimiter } from "../http.js";
import type {
  AdapterFetchContext,
  AdapterFetchResult,
  FinancialPeriodType,
  NormalizedFinancialMetric,
  NormalizedPeopleEvent,
  NormalizedRawItem,
  SourceAdapter,
} from "../types.js";

interface SecSubmissionsRecent {
  accessionNumber?: string[];
  filingDate?: string[];
  acceptanceDateTime?: string[];
  form?: string[];
  primaryDocument?: string[];
  primaryDocDescription?: string[];
  items?: string[];
}

interface SecSubmissionsPayload {
  filings?: { recent?: SecSubmissionsRecent };
}

interface SecFactUnitItem {
  start?: string;
  end?: string;
  val?: number;
  accn?: string;
  fy?: number;
  fp?: string;
  form?: string;
  filed?: string;
  frame?: string;
}

interface SecCompanyFactsPayload {
  facts?: {
    "us-gaap"?: Record<string, { units?: Record<string, SecFactUnitItem[]> }>;
    "ifrs-full"?: Record<string, { units?: Record<string, SecFactUnitItem[]> }>;
  };
}

const METRIC_TAG_PRIORITIES: Array<{ metricName: string; gaapTags: string[]; ifrsTags?: string[] }> = [
  {
    metricName: "revenue",
    gaapTags: [
      "RevenueFromContractWithCustomerExcludingAssessedTax",
      "Revenues",
      "SalesRevenueNet",
      "RevenueFromContractWithCustomerIncludingAssessedTax",
    ],
    ifrsTags: ["Revenue"],
  },
  { metricName: "gross_profit", gaapTags: ["GrossProfit"], ifrsTags: ["GrossProfit"] },
  { metricName: "operating_income", gaapTags: ["OperatingIncomeLoss"], ifrsTags: ["ProfitLossFromOperatingActivities"] },
  {
    metricName: "operating_cash_flow",
    gaapTags: ["NetCashProvidedByUsedInOperatingActivities"],
    ifrsTags: ["CashFlowsFromUsedInOperatingActivities"],
  },
  {
    metricName: "capex",
    gaapTags: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"],
    ifrsTags: ["PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities"],
  },
];

const ALLOWED_FACT_FORMS = new Set(["10-K", "10-Q", "10-K/A", "10-Q/A", "20-F", "20-F/A"]);
const ALLOWED_SUBMISSION_FORMS = new Set(["10-K", "10-Q", "8-K", "10-K/A", "10-Q/A", "8-K/A", "20-F"]);

export function classifyPeriodType(start: string | undefined, end: string | undefined): FinancialPeriodType | null {
  if (!end) return null;
  if (!start) return "INSTANT";
  const startMs = Date.parse(`${start}T00:00:00Z`);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
  const days = Math.round((endMs - startMs) / (1000 * 60 * 60 * 24));
  if (days >= 300) return "FY";
  if (days >= 60 && days <= 125) return "QTD";
  if (days >= 145 && days <= 299) return "YTD";
  return null;
}

function buildFiscalPeriodLabel(periodType: FinancialPeriodType, fy: number | undefined, fp: string | undefined, end: string): string {
  const year = fy ?? Number(end.slice(0, 4));
  if (periodType === "FY") return `FY${year}`;
  if (periodType === "QTD") return `${year}-${fp && /^Q[1-4]$/i.test(fp) ? fp.toUpperCase() : "QTD"}`;
  if (periodType === "YTD") return `${year}-${fp && /^Q[1-4]$/i.test(fp) ? fp.toUpperCase() : "YTD"}-YTD`;
  return `${year}-${fp ?? "INSTANT"}`;
}

function normalizeSecAcceptanceTime(raw: string | undefined): string | null {
  if (!raw?.trim()) return null;
  const d = new Date(raw.trim());
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function extractSecFinancialMetrics(
  companyTicker: string,
  cik: string,
  factsPayload: SecCompanyFactsPayload,
  acceptanceByAccn: Map<string, string>,
  minYear = 2021,
): NormalizedFinancialMetric[] {
  const usGaap = factsPayload.facts?.["us-gaap"] ?? {};
  const ifrs = factsPayload.facts?.["ifrs-full"] ?? {};
  const cikNum = Number(cik);
  const byKey = new Map<string, NormalizedFinancialMetric>();

  for (const spec of METRIC_TAG_PRIORITIES) {
    const covered = new Set<string>();
    const candidates: Array<{ tag: string; items: SecFactUnitItem[] }> = [];
    for (const tag of spec.gaapTags) {
      if (usGaap[tag]?.units?.USD) candidates.push({ tag: `us-gaap:${tag}`, items: usGaap[tag]!.units!.USD! });
    }
    for (const tag of spec.ifrsTags ?? []) {
      if (ifrs[tag]?.units?.USD) candidates.push({ tag: `ifrs-full:${tag}`, items: ifrs[tag]!.units!.USD! });
    }

    for (const { tag, items } of candidates) {
      const tagKeys = new Set<string>();
      for (const item of items) {
        if (!item.form || !ALLOWED_FACT_FORMS.has(item.form)) continue;
        if (typeof item.val !== "number" || !Number.isFinite(item.val)) continue;
        if (!item.end || !item.filed || Number(item.end.slice(0, 4)) < minYear) continue;
        const periodType = classifyPeriodType(item.start, item.end);
        if (!periodType || periodType === "INSTANT") continue;

        const accn = item.accn ?? null;
        const scopeKey = `${periodType}|${item.start ?? ""}|${item.end}|${accn ?? ""}`;
        if (covered.has(scopeKey)) continue;

        const acceptedAt = accn ? (acceptanceByAccn.get(accn) ?? null) : null;
        const disclosedAt = acceptedAt ?? `${item.filed}T23:59:59.000Z`;
        const accnClean = accn ? accn.replace(/-/g, "") : "";
        const sourceUrl = accn
          ? `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accnClean}/${accn}-index.htm`
          : `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik.padStart(10, "0")}.json`;

        byKey.set(`${spec.metricName}|${scopeKey}`, {
          companyTicker,
          metricName: spec.metricName,
          periodType,
          fiscalPeriod: buildFiscalPeriodLabel(periodType, item.fy, item.fp, item.end),
          periodStart: item.start ?? null,
          periodEnd: item.end,
          filedDate: item.filed,
          acceptedAt,
          disclosedAt,
          value: item.val,
          unit: "USD",
          xbrlTag: tag,
          frame: item.frame ?? null,
          filingType: item.form,
          accessionNo: accn,
          isAmended: item.form.endsWith("/A"),
          sourceUrl,
        });
        tagKeys.add(scopeKey);
      }
      for (const k of tagKeys) covered.add(k);
    }
  }

  const groupKey = (m: NormalizedFinancialMetric) =>
    `${m.periodType}|${m.periodStart ?? ""}|${m.periodEnd}|${m.accessionNo ?? ""}`;
  const grouped = new Map<string, Map<string, NormalizedFinancialMetric>>();
  for (const m of byKey.values()) {
    const gk = groupKey(m);
    let bucket = grouped.get(gk);
    if (!bucket) {
      bucket = new Map();
      grouped.set(gk, bucket);
    }
    bucket.set(m.metricName, m);
  }

  for (const [gk, bucket] of grouped.entries()) {
    const rev = bucket.get("revenue");
    const gp = bucket.get("gross_profit");
    if (rev && gp && rev.value !== 0) {
      byKey.set(`gross_margin|${gk}`, {
        ...gp,
        metricName: "gross_margin",
        value: Number(((gp.value / rev.value) * 100).toFixed(4)),
        unit: "percent",
        xbrlTag: "derived:gross_profit/revenue",
      });
    }
    const ocf = bucket.get("operating_cash_flow");
    const capex = bucket.get("capex");
    if (ocf && capex) {
      byKey.set(`free_cash_flow|${gk}`, {
        ...ocf,
        metricName: "free_cash_flow",
        value: ocf.value - Math.abs(capex.value),
        unit: "USD",
        xbrlTag: "derived:operating_cash_flow-capex",
      });
    }
  }

  return Array.from(byKey.values());
}

interface SecSnapshotFiling {
  ticker: string;
  form: string;
  accessionNo: string;
  filedDate: string;
  acceptedAt?: string | null;
  items?: string;
  description?: string;
  url: string;
  summaryText?: string;
}

interface SecSnapshotFile {
  filings?: SecSnapshotFiling[];
  metrics?: NormalizedFinancialMetric[];
  peopleEvents?: NormalizedPeopleEvent[];
}

export class SecEdgarAdapter implements SourceAdapter {
  readonly sourceType = "sec_edgar";
  readonly name = "SEC EDGAR";
  private readonly rateLimiter = new HostRateLimiter(260);

  constructor(
    private readonly snapshotPath = path.resolve(process.cwd(), "data", "snapshots", "sec-edgar.json"),
  ) {}

  private async loadSnapshot(): Promise<{ snapshot: SecSnapshotFile | null; error: string | null }> {
    if (!existsSync(this.snapshotPath)) return { snapshot: null, error: null };
    try {
      return {
        snapshot: JSON.parse(await readFile(this.snapshotPath, "utf-8")) as SecSnapshotFile,
        error: null,
      };
    } catch (err) {
      return {
        snapshot: null,
        error: `SEC snapshot parse failed (${this.snapshotPath}): ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async fetch(ctx: AdapterFetchContext): Promise<AdapterFetchResult> {
    const source = ctx.sources.find((s) => s.sourceType === "sec_edgar" && s.enabled);
    if (!source) return { rawItems: [], financialMetrics: [], peopleEvents: [], errors: [] };

    const rawItems: NormalizedRawItem[] = [];
    const financialMetrics: NormalizedFinancialMetric[] = [];
    const peopleEvents: NormalizedPeopleEvent[] = [];
    const errors: string[] = [];
    const headers = { "User-Agent": ctx.secUserAgent, Accept: "application/json" };
    const loadedSnap = await this.loadSnapshot();
    const snapshot = loadedSnap.snapshot;
    if (loadedSnap.error) errors.push(loadedSnap.error);
    const seenMetricKeys = new Set<string>();
    const seenRawHashes = new Set<string>();

    const recordMetric = (m: NormalizedFinancialMetric) => {
      const k = `${m.companyTicker}|${m.metricName}|${m.periodType}|${m.periodStart ?? ""}|${m.periodEnd}|${m.accessionNo ?? ""}`;
      if (seenMetricKeys.has(k)) return;
      seenMetricKeys.add(k);
      financialMetrics.push(m);
    };

    for (const company of ctx.companies) {
      if (!company.isPublic || !company.cik) continue;
      const cik10 = company.cik.padStart(10, "0");
      const cikNum = Number(company.cik);
      const acceptanceByAccn = new Map<string, string>();
      let liveSubmissionsOk = false;
      let liveFactsOk = false;

      try {
        const subRes = await fetchWithRetry(
          `https://data.sec.gov/submissions/CIK${cik10}.json`,
          { headers },
          { rateLimiter: this.rateLimiter, fetchImpl: ctx.fetchImpl, timeoutMs: 8_000, maxRetries: 0 },
        );
        if (!subRes.ok) throw new Error(`SEC submissions HTTP ${subRes.status} for ${company.ticker}`);
        const subPayload = (await subRes.json()) as SecSubmissionsPayload;
        const recent = subPayload.filings?.recent;
        const accns = recent?.accessionNumber ?? [];
        const filingDates = recent?.filingDate ?? [];
        const acceptTimes = recent?.acceptanceDateTime ?? [];
        const forms = recent?.form ?? [];
        const primaryDocs = recent?.primaryDocument ?? [];
        const descriptions = recent?.primaryDocDescription ?? [];
        const itemsList = recent?.items ?? [];

        let keptCount = 0;
        for (let i = 0; i < accns.length; i++) {
          const accn = accns[i];
          const form = forms[i];
          const filed = filingDates[i];
          if (!accn || !form || !filed) continue;

          const acceptedAt = normalizeSecAcceptanceTime(acceptTimes[i]);
          if (acceptedAt) acceptanceByAccn.set(accn, acceptedAt);
          if (!ALLOWED_SUBMISSION_FORMS.has(form)) continue;
          const disclosedAt = acceptedAt ?? `${filed}T23:59:59.000Z`;
          if (ctx.since && new Date(disclosedAt) < ctx.since) continue;
          if (keptCount >= 25) continue;
          keptCount += 1;

          const primaryDoc = primaryDocs[i] ?? "";
          const desc = descriptions[i] || form;
          const itemsRaw = Array.isArray(itemsList[i])
            ? (itemsList[i] as unknown as string[]).join(", ")
            : String(itemsList[i] ?? "");
          const accnClean = accn.replace(/-/g, "");
          const filingUrl = primaryDoc
            ? `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accnClean}/${primaryDoc}`
            : `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accnClean}/${accn}-index.htm`;

          const title = `${company.ticker} SEC ${form} filed ${filed}${itemsRaw ? ` (Items: ${itemsRaw})` : ""}`;
          const bodyText = [
            `${company.name} (${company.ticker}) filed SEC Form ${form} on ${filed} (Accession: ${accn}).`,
            `Description: ${desc}.`,
            itemsRaw ? `Reported Form 8-K Items: ${itemsRaw}.` : "",
            `Official SEC EDGAR filing link: ${filingUrl}`,
          ]
            .filter(Boolean)
            .join("\n\n");
          // Deterministic canonical SEC filing identity: (ticker, accessionNo) ensures live <-> snapshot idempotency.
          const contentHash = computeContentHash("sec_edgar", `${company.ticker}:${accn}`, `${company.ticker}:${accn}`);
          seenRawHashes.add(contentHash);

          rawItems.push({
            sourceId: source.id,
            sourceType: "sec_edgar",
            externalId: accn,
            contentHash,
            eventClusterId: `sec:${company.ticker}:${accn}`,
            title,
            author: company.name,
            publishedAt: disclosedAt,
            url: filingUrl,
            bodyText,
            locatorPrefix: `sec:${form}:${accn}`,
            companyTickersHint: [company.ticker],
            metadata: { form, accessionNo: accn, filedDate: filed, acceptedAt, items: itemsRaw },
          });

          if ((form === "8-K" || form === "8-K/A") && /\b5\.02\b/.test(itemsRaw)) {
            peopleEvents.push({
              companyTicker: company.ticker,
              personName: `${company.ticker} Form 8-K Item 5.02 Disclosure (${filed})`,
              role: "Executive / Director",
              changeType: "executive_disclosure_8k_502",
              eventDate: filed,
              disclosedAt,
              evidenceTier: 1,
              status: "confirmed",
              summary: `${company.name} (${company.ticker}) disclosed executive/director change under SEC Form ${form} Item 5.02 on ${filed}.`,
              sourceUrl: filingUrl,
              rawItemContentHash: contentHash,
            });
          }
        }
        liveSubmissionsOk = true;
      } catch (err) {
        const hasSnapFilings = (snapshot?.filings ?? []).some((f) => {
          if (f.ticker.toUpperCase() !== company.ticker) return false;
          const d = f.acceptedAt ?? `${f.filedDate}T23:59:59.000Z`;
          return !ctx.since || new Date(d) >= ctx.since;
        });
        if (!hasSnapFilings) {
          errors.push(`SEC submissions failed for ${company.ticker}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      try {
        const factsRes = await fetchWithRetry(
          `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik10}.json`,
          { headers },
          { rateLimiter: this.rateLimiter, fetchImpl: ctx.fetchImpl, timeoutMs: 10_000, maxRetries: 0 },
        );
        if (!factsRes.ok) throw new Error(`SEC companyfacts HTTP ${factsRes.status} for ${company.ticker}`);
        const factsPayload = (await factsRes.json()) as SecCompanyFactsPayload;
        for (const m of extractSecFinancialMetrics(company.ticker, company.cik, factsPayload, acceptanceByAccn)) {
          recordMetric(m);
        }
        liveFactsOk = true;
      } catch (err) {
        const hasSnapMetrics = (snapshot?.metrics ?? []).some((m) => {
          if (m.companyTicker.toUpperCase() !== company.ticker) return false;
          const d = m.disclosedAt || m.acceptedAt || `${m.filedDate}T23:59:59.000Z`;
          return !ctx.since || new Date(d) >= ctx.since;
        });
        if (!hasSnapMetrics) {
          errors.push(`SEC companyfacts failed for ${company.ticker}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // Fallback/enrichment from verified local SEC snapshot when live endpoint timed out
      if (snapshot) {
        const filingHashByAccn = new Map<string, string>();
        const filingHashByUrl = new Map<string, string>();
        if (!liveSubmissionsOk) {
          for (const f of snapshot.filings ?? []) {
            if (f.ticker.toUpperCase() !== company.ticker) continue;
            const disclosedAt = f.acceptedAt ?? `${f.filedDate}T23:59:59.000Z`;
            if (ctx.since && new Date(disclosedAt) < ctx.since) continue;
            const title = `${company.ticker} SEC ${f.form} filed ${f.filedDate}${f.items ? ` (Items: ${f.items})` : ""}`;
            const bodyText =
              f.summaryText?.trim() ||
              [
                `${company.name} (${company.ticker}) filed SEC Form ${f.form} on ${f.filedDate} (Accession: ${f.accessionNo}).`,
                f.description ? `Description: ${f.description}.` : "",
                f.items ? `Reported Form 8-K Items: ${f.items}.` : "",
                `Official filing link: ${f.url}`,
              ]
                .filter(Boolean)
                .join("\n\n");
            const contentHash = computeContentHash("sec_edgar", `${company.ticker}:${f.accessionNo}`, `${company.ticker}:${f.accessionNo}`);
            filingHashByAccn.set(f.accessionNo, contentHash);
            if (f.url) filingHashByUrl.set(f.url, contentHash);
            if (!seenRawHashes.has(contentHash)) {
              seenRawHashes.add(contentHash);
              rawItems.push({
                sourceId: source.id,
                sourceType: "sec_edgar",
                externalId: f.accessionNo,
                contentHash,
                eventClusterId: `sec:${company.ticker}:${f.accessionNo}`,
                title,
                author: company.name,
                publishedAt: disclosedAt,
                url: f.url,
                bodyText,
                locatorPrefix: `sec:${f.form}:${f.accessionNo}`,
                companyTickersHint: [company.ticker],
                metadata: { form: f.form, accessionNo: f.accessionNo, filedDate: f.filedDate, via: "snapshot" },
              });
            }
          }
        }

        if (!liveFactsOk) {
          for (const m of snapshot.metrics ?? []) {
            if (m.companyTicker.toUpperCase() !== company.ticker) continue;
            const disclosedAt = m.disclosedAt || m.acceptedAt || `${m.filedDate}T23:59:59.000Z`;
            if (ctx.since && new Date(disclosedAt) < ctx.since) continue;
            recordMetric({
              ...m,
              companyTicker: company.ticker,
              disclosedAt,
              rawItemContentHash: m.accessionNo ? (filingHashByAccn.get(m.accessionNo) ?? m.rawItemContentHash) : m.rawItemContentHash,
            });
          }
        }

        if (!liveSubmissionsOk) {
          for (const pe of snapshot.peopleEvents ?? []) {
            if (pe.companyTicker.toUpperCase() !== company.ticker) continue;
            if (ctx.since && new Date(pe.disclosedAt) < ctx.since) continue;
            peopleEvents.push({
              ...pe,
              companyTicker: company.ticker,
              rawItemContentHash:
                pe.rawItemContentHash ?? (pe.sourceUrl ? filingHashByUrl.get(pe.sourceUrl) : undefined),
            });
          }
        }
      }
    }

    return { rawItems, financialMetrics, peopleEvents, errors };
  }
}
