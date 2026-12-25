export interface CompanyRecord {
  id: number;
  ticker: string;
  name: string;
  aliases: string[];
  isPublic: boolean;
  sectorTags: string[];
  cik: string | null;
}

export interface SourceRecord {
  id: number;
  sourceType: string;
  name: string;
  url: string;
  publisherGroup: string | null;
  credibilityTier: 1 | 2 | 3 | 4;
  roleLabel: string;
  config: Record<string, unknown>;
  enabled: boolean;
}

export interface NormalizedRawItem {
  sourceId: number;
  sourceType: string;
  externalId: string | null;
  contentHash: string;
  eventClusterId: string;
  title: string;
  author: string | null;
  publishedAt: string;
  url: string;
  bodyText: string;
  locatorPrefix: string;
  companyTickersHint?: string[];
  metadata: Record<string, unknown>;
}

export type FinancialPeriodType = "FY" | "QTD" | "YTD" | "INSTANT";

export interface NormalizedFinancialMetric {
  companyTicker: string;
  metricName: string;
  periodType: FinancialPeriodType;
  fiscalPeriod: string;
  periodStart: string | null;
  periodEnd: string;
  filedDate: string | null;
  acceptedAt: string | null;
  disclosedAt: string;
  value: number;
  unit: string;
  xbrlTag: string | null;
  frame: string | null;
  filingType: string | null;
  accessionNo: string | null;
  isAmended: boolean;
  sourceUrl: string | null;
  rawItemContentHash?: string | null;
}

export interface NormalizedPeopleEvent {
  companyTicker: string;
  personName: string;
  role: string | null;
  changeType: string;
  eventDate: string | null;
  disclosedAt: string;
  evidenceTier: 1 | 2 | 3 | 4;
  status: string;
  summary: string;
  sourceUrl: string | null;
  rawItemContentHash?: string | null;
}

export interface AdapterFetchContext {
  companies: CompanyRecord[];
  sources: SourceRecord[];
  since?: Date;
  secUserAgent: string;
  fetchImpl?: typeof fetch;
}

export interface AdapterFetchResult {
  rawItems: NormalizedRawItem[];
  financialMetrics: NormalizedFinancialMetric[];
  peopleEvents: NormalizedPeopleEvent[];
  errors: string[];
}

export interface SourceAdapter {
  readonly sourceType: string;
  readonly name: string;
  fetch(ctx: AdapterFetchContext): Promise<AdapterFetchResult>;
}
