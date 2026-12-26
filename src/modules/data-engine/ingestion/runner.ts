import type { Pool } from "pg";
import { loadConfig } from "../../../config.js";
import { loadActiveAliasMap } from "../../memory/semantic.js";
import { ArxivAdapter } from "./adapters/arxiv.js";
import { HackerNewsAdapter } from "./adapters/hacker-news.js";
import { RedditAdapter } from "./adapters/reddit.js";
import { RssAdapter } from "./adapters/rss.js";
import { SecEdgarAdapter } from "./adapters/sec-edgar.js";
import { TwitterXAdapter } from "./adapters/twitter-x.js";
import { YouTubeAdapter } from "./adapters/youtube.js";
import { chunkBodyText, matchCompaniesForItem } from "./chunker.js";
import type { CompanyRecord, SourceAdapter, SourceRecord } from "./types.js";

export interface IngestRunOptions {
  tickers?: string[];
  sourceTypes?: string[];
  since?: Date;
  mode?: "incremental" | "full";
  adapters?: SourceAdapter[];
  fetchImpl?: typeof fetch;
  secUserAgent?: string;
}

export interface IngestRunSummary {
  runId: number;
  status: "success" | "partial_success" | "failed";
  companies: string[];
  sourcesRun: string[];
  itemsFetched: number;
  itemsInserted: number;
  itemsDeduped: number;
  chunksCreated: number;
  financialMetricsUpserted: number;
  peopleEventsInserted: number;
  errors: string[];
}

export function getDefaultAdapters(): SourceAdapter[] {
  return [
    new SecEdgarAdapter(),
    new RssAdapter("rss"),
    new RssAdapter("podcast"),
    new YouTubeAdapter(),
    new TwitterXAdapter(),
    new HackerNewsAdapter(),
    new RedditAdapter(),
    new ArxivAdapter(),
  ];
}

export async function runIngestion(
  pool: Pool,
  options: IngestRunOptions = {},
): Promise<IngestRunSummary> {
  const cfg = loadConfig();
  const requestedTickers = options.tickers?.map((t) => t.trim().toUpperCase()).filter(Boolean);

  const companyRows = await pool.query<{
    id: string;
    ticker: string;
    name: string;
    aliases: string[];
    is_public: boolean;
    sector_tags: string[];
    cik: string | null;
  }>(
    requestedTickers && requestedTickers.length > 0
      ? "SELECT id, ticker, name, aliases, is_public, sector_tags, cik FROM companies WHERE ticker = ANY($1::text[]) ORDER BY id"
      : "SELECT id, ticker, name, aliases, is_public, sector_tags, cik FROM companies ORDER BY id",
    requestedTickers && requestedTickers.length > 0 ? [requestedTickers] : [],
  );

  const companies: CompanyRecord[] = companyRows.rows.map((r) => ({
    id: Number(r.id),
    ticker: r.ticker,
    name: r.name,
    aliases: Array.isArray(r.aliases) ? r.aliases.map(String) : [],
    isPublic: r.is_public,
    sectorTags: Array.isArray(r.sector_tags) ? r.sector_tags.map(String) : [],
    cik: r.cik,
  }));

  if (requestedTickers && requestedTickers.length > 0) {
    const found = new Set(companies.map((c) => c.ticker));
    const missing = requestedTickers.filter((t) => !found.has(t));
    if (missing.length > 0) throw new Error(`Unknown company ticker(s): ${missing.join(", ")}`);
  }

  const companyByTicker = new Map(companies.map((c) => [c.ticker, c]));
  const extraAliasesByCompanyId = await loadActiveAliasMap(pool, new Date());

  const sourceRows = await pool.query<{
    id: string;
    source_type: string;
    name: string;
    url: string;
    publisher_group: string | null;
    credibility_tier: number;
    role_label: string;
    config: Record<string, unknown>;
    enabled: boolean;
  }>(
    "SELECT id, source_type, name, url, publisher_group, credibility_tier, role_label, config, enabled FROM sources WHERE enabled = true ORDER BY id",
  );

  const sources: SourceRecord[] = sourceRows.rows.map((r) => ({
    id: Number(r.id),
    sourceType: r.source_type,
    name: r.name,
    url: r.url,
    publisherGroup: r.publisher_group,
    credibilityTier: r.credibility_tier as 1 | 2 | 3 | 4,
    roleLabel: r.role_label,
    config: r.config ?? {},
    enabled: r.enabled,
  }));

  const allAdapters = options.adapters ?? getDefaultAdapters();
  const activeAdapters =
    options.sourceTypes && options.sourceTypes.length > 0
      ? allAdapters.filter((a) => options.sourceTypes!.includes(a.sourceType))
      : allAdapters;

  const sourcesRun = activeAdapters.map((a) => a.sourceType);
  const runInsert = await pool.query<{ id: string }>(
    `INSERT INTO ingest_runs (mode, companies, sources_run, status)
     VALUES ($1, $2::jsonb, $3::jsonb, 'running')
     RETURNING id`,
    [
      options.mode ?? "incremental",
      JSON.stringify(companies.map((c) => c.ticker)),
      JSON.stringify(sourcesRun),
    ],
  );
  const runId = Number(runInsert.rows[0]!.id);

  let itemsFetched = 0;
  let itemsInserted = 0;
  let itemsDeduped = 0;
  let chunksCreated = 0;
  let financialMetricsUpserted = 0;
  let peopleEventsInserted = 0;
  const errors: string[] = [];
  let adaptersSucceeded = 0;
  const rawItemIdByHash = new Map<string, number>();

  for (const adapter of activeAdapters) {
    try {
      const result = await adapter.fetch({
        companies,
        sources,
        since: options.since,
        secUserAgent: options.secUserAgent ?? cfg.secUserAgent,
        fetchImpl: options.fetchImpl,
      });

      if (result.errors.length > 0) errors.push(...result.errors);
      if (
        result.rawItems.length > 0 ||
        result.financialMetrics.length > 0 ||
        result.peopleEvents.length > 0 ||
        result.errors.length === 0
      ) {
        adaptersSucceeded += 1;
      }

      for (const item of result.rawItems) {
        itemsFetched += 1;
        let rawItemId: number;
        let canonicalTitle = item.title;
        let canonicalBodyText = item.bodyText;

        // Upgrade compatibility: for SEC EDGAR filings, check legacy rows keyed by (source_id, external_id)
        // that may have been persisted with body-derived content_hash on earlier schema versions.
        let legacyMatch: { id: string; title: string; body_text: string } | undefined;
        if (item.sourceType === "sec_edgar" && item.externalId) {
          const legacyRes = await pool.query<{ id: string; title: string; body_text: string }>(
            `SELECT id, title, body_text
             FROM raw_items
             WHERE source_id = $1 AND external_id = $2
             ORDER BY id ASC
             LIMIT 1`,
            [item.sourceId, item.externalId],
          );
          legacyMatch = legacyRes.rows[0];
        }

        if (legacyMatch) {
          itemsDeduped += 1;
          rawItemId = Number(legacyMatch.id);
          canonicalTitle = legacyMatch.title;
          canonicalBodyText = legacyMatch.body_text;
          rawItemIdByHash.set(item.contentHash, rawItemId);
        } else {
          const inserted = await pool.query<{ id: string }>(
            `INSERT INTO raw_items (
               source_id, external_id, content_hash, event_cluster_id,
               title, author, published_at, url, body_text, metadata
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9, $10::jsonb)
             ON CONFLICT (content_hash) DO NOTHING
             RETURNING id`,
            [
              item.sourceId,
              item.externalId,
              item.contentHash,
              item.eventClusterId,
              item.title,
              item.author,
              item.publishedAt,
              item.url,
              item.bodyText,
              JSON.stringify(item.metadata ?? {}),
            ],
          );

          if (inserted.rows.length === 0) {
            itemsDeduped += 1;
            const existing = await pool.query<{ id: string; title: string; body_text: string }>(
              "SELECT id, title, body_text FROM raw_items WHERE content_hash = $1",
              [item.contentHash],
            );
            if (!existing.rows[0]) continue;
            rawItemId = Number(existing.rows[0].id);
            canonicalTitle = existing.rows[0].title;
            canonicalBodyText = existing.rows[0].body_text;
            rawItemIdByHash.set(item.contentHash, rawItemId);
          } else {
            rawItemId = Number(inserted.rows[0]!.id);
            rawItemIdByHash.set(item.contentHash, rawItemId);
            itemsInserted += 1;
          }
        }

        // Always run company matching & idempotent chunk upsert against the persisted canonical body_text
        // so cross-company articles backfill missing chunks while preserving [charStart, charEnd) offsets.
        const matchedCompanies = matchCompaniesForItem(
          canonicalTitle,
          canonicalBodyText,
          companies,
          extraAliasesByCompanyId,
          item.companyTickersHint,
        );
        if (matchedCompanies.length === 0) continue;

        const chunks = chunkBodyText(canonicalBodyText, item.locatorPrefix);
        for (const company of matchedCompanies) {
          for (const chunk of chunks) {
            const chunkRes = await pool.query<{ id: string }>(
              `INSERT INTO evidence_chunks (
                 raw_item_id, company_id, topic_tags, location_ref, quote_text, char_start, char_end
               )
               VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)
               ON CONFLICT (raw_item_id, company_id, location_ref) DO NOTHING
               RETURNING id`,
              [
                rawItemId,
                company.id,
                JSON.stringify(chunk.topicTags),
                chunk.locationRef,
                chunk.quoteText,
                chunk.charStart,
                chunk.charEnd,
              ],
            );
            if (chunkRes.rows.length > 0) chunksCreated += 1;
          }
        }
      }

      for (const fm of result.financialMetrics) {
        const company = companyByTicker.get(fm.companyTicker);
        if (!company) continue;
        const rawItemId = fm.rawItemContentHash ? (rawItemIdByHash.get(fm.rawItemContentHash) ?? null) : null;
        await pool.query(
          `INSERT INTO financial_metrics (
             company_id, metric_name, period_type, fiscal_period,
             period_start, period_end, filed_date, accepted_at, disclosed_at,
             value, unit, xbrl_tag, frame, filing_type, accession_no, is_amended, source_url, raw_item_id
           )
           VALUES ($1, $2, $3, $4, $5::date, $6::date, $7::date, $8::timestamptz, $9::timestamptz,
                   $10, $11, $12, $13, $14, $15, $16, $17, $18)
           ON CONFLICT (company_id, metric_name, period_type, period_start, period_end, accession_no)
           DO UPDATE SET
             fiscal_period = EXCLUDED.fiscal_period,
             filed_date = EXCLUDED.filed_date,
             accepted_at = COALESCE(EXCLUDED.accepted_at, financial_metrics.accepted_at),
             disclosed_at = EXCLUDED.disclosed_at,
             value = EXCLUDED.value,
             unit = EXCLUDED.unit,
             xbrl_tag = EXCLUDED.xbrl_tag,
             frame = COALESCE(EXCLUDED.frame, financial_metrics.frame),
             filing_type = EXCLUDED.filing_type,
             is_amended = EXCLUDED.is_amended,
             source_url = COALESCE(EXCLUDED.source_url, financial_metrics.source_url)
           WHERE NOT (
             financial_metrics.accession_no IS NOT NULL
             AND COALESCE(financial_metrics.xbrl_tag, '') NOT LIKE '%yahoo-finance%'
             AND (
               EXCLUDED.accession_no IS NULL
               OR COALESCE(EXCLUDED.xbrl_tag, '') LIKE '%yahoo-finance%'
             )
           )`,
          [
            company.id,
            fm.metricName,
            fm.periodType,
            fm.fiscalPeriod,
            fm.periodStart,
            fm.periodEnd,
            fm.filedDate,
            fm.acceptedAt,
            fm.disclosedAt,
            fm.value,
            fm.unit,
            fm.xbrlTag,
            fm.frame,
            fm.filingType,
            fm.accessionNo,
            fm.isAmended,
            fm.sourceUrl,
            rawItemId,
          ],
        );
        financialMetricsUpserted += 1;
      }

      // Matches both legacy main ("SEC 8-K Item 5.02 Officer/Director Disclosure (...)") and v2 ("<TICKER> Form 8-K Item 5.02 Disclosure (...)")
      const isPlaceholder502Name = (name: string) => /\b8-K\s+Item\s+5\.02\b.*\bDisclosure\b/i.test(name);
      for (const pe of result.peopleEvents) {
        const company = companyByTicker.get(pe.companyTicker);
        if (!company) continue;
        const rawItemId = pe.rawItemContentHash ? (rawItemIdByHash.get(pe.rawItemContentHash) ?? null) : null;
        let chunkId: number | null = null;
        if (rawItemId) {
          const firstChunk = await pool.query<{ id: string }>(
            "SELECT id FROM evidence_chunks WHERE raw_item_id = $1 AND company_id = $2 ORDER BY id LIMIT 1",
            [rawItemId, company.id],
          );
          if (firstChunk.rows[0]) chunkId = Number(firstChunk.rows[0].id);
        }

        // Prevent duplicate placeholder vs named executive rows for the exact same SEC 8-K Item 5.02 filing.
        if (pe.changeType === "executive_disclosure_8k_502" && rawItemId !== null) {
          const existing502 = await pool.query<{ id: string; person_name: string }>(
            `SELECT id, person_name
             FROM people_timeline
             WHERE company_id = $1 AND change_type = $2 AND raw_item_id = $3`,
            [company.id, pe.changeType, rawItemId],
          );
          if (existing502.rows.length > 0) {
            const incomingIsPlaceholder = isPlaceholder502Name(pe.personName);
            if (incomingIsPlaceholder) {
              // Filing is already represented (by named executive or identical placeholder); skip duplicate.
              continue;
            }
            const placeholderIds = existing502.rows
              .filter((r) => isPlaceholder502Name(r.person_name))
              .map((r) => Number(r.id));
            if (placeholderIds.length > 0) {
              await pool.query("DELETE FROM people_timeline WHERE id = ANY($1::bigint[])", [placeholderIds]);
            }
          }
        }

        const peRes = await pool.query<{ id: string }>(
          `INSERT INTO people_timeline (
             company_id, person_name, role, change_type, event_date,
             disclosed_at, evidence_tier, status, raw_item_id, chunk_id, summary, source_url
           )
           VALUES ($1, $2, $3, $4, $5::date, $6::timestamptz, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (company_id, person_name, change_type, event_date, raw_item_id) DO NOTHING
           RETURNING id`,
          [
            company.id,
            pe.personName,
            pe.role,
            pe.changeType,
            pe.eventDate,
            pe.disclosedAt,
            pe.evidenceTier,
            pe.status,
            rawItemId,
            chunkId,
            pe.summary,
            pe.sourceUrl,
          ],
        );
        if (peRes.rows.length > 0) peopleEventsInserted += 1;
      }
    } catch (err) {
      errors.push(`Adapter ${adapter.sourceType} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const status: "success" | "partial_success" | "failed" =
    errors.length === 0 ? "success" : adaptersSucceeded > 0 ? "partial_success" : "failed";

  await pool.query(
    `UPDATE ingest_runs
     SET finished_at = now(), items_fetched = $2, items_inserted = $3,
         items_deduped = $4, chunks_created = $5, status = $6, error_summary = $7
     WHERE id = $1`,
    [runId, itemsFetched, itemsInserted, itemsDeduped, chunksCreated, status, errors.length > 0 ? errors.join(" | ") : null],
  );

  return {
    runId,
    status,
    companies: companies.map((c) => c.ticker),
    sourcesRun,
    itemsFetched,
    itemsInserted,
    itemsDeduped,
    chunksCreated,
    financialMetricsUpserted,
    peopleEventsInserted,
    errors,
  };
}
