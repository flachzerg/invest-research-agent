import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import type { Pool } from "pg";
import { loadConfig, parseUtcTimestamp, redactSecrets, type AppConfig } from "../../config.js";
import { ContextCompiler } from "../../modules/context-builder/compiler.js";
import { runIngestion } from "../../modules/data-engine/ingestion/runner.js";
import { detectSignals } from "../../modules/data-engine/signals/detector.js";
import { createPool } from "../../modules/data-engine/storage/pool.js";
import {
  getCompanyByTicker,
  getPeopleChanges,
  getSignals,
  queryFinancialTrends,
  searchEvidence,
} from "../../modules/data-engine/storage/queries.js";
import { MemoryService } from "../../modules/memory/index.js";
import { runResearchSession } from "../../runtime/pi/session-runner.js";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

async function inspectWorkingSessions(sessionsDir: string, ticker: string): Promise<unknown[]> {
  if (!existsSync(sessionsDir)) return [];
  const files = (await readdir(sessionsDir)).filter((f) => f.endsWith(".jsonl")).sort().reverse();
  const prefix = `${ticker.toLowerCase()}-`;
  const matching = files.filter((f) => f.toLowerCase().startsWith(prefix)).slice(0, 6);
  const summaries: unknown[] = [];

  for (const file of matching) {
    try {
      const raw = await readFile(path.join(sessionsDir, file), "utf-8");
      const lines = raw.split(/\r?\n/).filter(Boolean);
      const nodes: Array<{ id: string; parentId: string | null; type: string; customType?: string; timestamp?: string }> = [];
      let latestWorkingState: unknown = null;

      for (const line of lines) {
        const entry = JSON.parse(line) as Record<string, unknown>;
        if (entry.type === "session") continue;
        if (typeof entry.id === "string") {
          nodes.push({
            id: entry.id,
            parentId: typeof entry.parentId === "string" ? entry.parentId : null,
            type: String(entry.type ?? "unknown"),
            customType: typeof entry.customType === "string" ? entry.customType : undefined,
            timestamp: typeof entry.timestamp === "string" ? entry.timestamp : undefined,
          });
        }
        if (entry.type === "custom" && entry.customType === "research_working_state") {
          latestWorkingState = entry.data ?? null;
        }
      }

      summaries.push({
        sessionId: file.replace(/\.jsonl$/, ""),
        entryCount: nodes.length,
        latestWorkingState,
        branchNodes: nodes.slice(-24),
      });
    } catch {
      // Skip unreadable session file
    }
  }
  return summaries;
}

export function createApiServer(options: {
  pool: Pool;
  config: AppConfig;
  webDistDir?: string;
  sessionsDir?: string;
}): http.Server {
  const { pool, config } = options;
  const webDistDir = options.webDistDir ?? path.join(process.cwd(), "apps", "web", "dist");
  const sessionsDir = options.sessionsDir ?? path.join(process.cwd(), ".sessions");
  const compiler = new ContextCompiler(pool);
  const memoryService = new MemoryService(pool);

  return http.createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      const parsedUrl = new URL(req.url ?? "/", `http://localhost:${config.webPort}`);
      const pathname = parsedUrl.pathname;

      if (method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        });
        res.end();
        return;
      }

      // 1. Health
      if (method === "GET" && pathname === "/api/health") {
        const dbCheck = await pool.query<{ now: string }>("SELECT now()::text AS now");
        sendJson(res, 200, {
          ok: true,
          dbTime: dbCheck.rows[0]?.now ?? null,
          llmProvider: config.llmProvider,
          llmModel: config.llmModel,
          llmConfigured: Boolean(config.llmApiKey),
        });
        return;
      }

      // 2. Overview
      if (method === "GET" && pathname === "/api/overview") {
        const [countsRes, sourcesRes, runsRes] = await Promise.all([
          pool.query<{
            companies: string;
            sources: string;
            raw_items: string;
            evidence_chunks: string;
            financial_metrics: string;
            people_timeline: string;
            signals: string;
            reports: string;
            tool_traces: string;
            context_snapshots: string;
            episodic_memory: string;
            semantic_memory: string;
          }>(`SELECT
                (SELECT count(*) FROM companies)::text AS companies,
                (SELECT count(*) FROM sources)::text AS sources,
                (SELECT count(*) FROM raw_items)::text AS raw_items,
                (SELECT count(*) FROM evidence_chunks)::text AS evidence_chunks,
                (SELECT count(*) FROM financial_metrics)::text AS financial_metrics,
                (SELECT count(*) FROM people_timeline)::text AS people_timeline,
                (SELECT count(*) FROM signals)::text AS signals,
                (SELECT count(*) FROM reports)::text AS reports,
                (SELECT count(*) FROM tool_traces)::text AS tool_traces,
                (SELECT count(*) FROM context_snapshots)::text AS context_snapshots,
                (SELECT count(*) FROM episodic_memory)::text AS episodic_memory,
                (SELECT count(*) FROM semantic_memory)::text AS semantic_memory`),
          pool.query<{
            id: string;
            name: string;
            source_type: string;
            credibility_tier: number;
            role_label: string;
            enabled: boolean;
            item_count: string;
          }>(`SELECT s.id, s.name, s.source_type, s.credibility_tier, s.role_label, s.enabled,
                     count(r.id)::text AS item_count
              FROM sources s
              LEFT JOIN raw_items r ON r.source_id = s.id
              GROUP BY s.id
              ORDER BY s.credibility_tier ASC, s.id ASC`),
          pool.query<{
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
          }>(`SELECT id, mode, status, started_at::text, finished_at::text,
                     items_fetched, items_inserted, items_deduped, chunks_created, error_summary
              FROM ingest_runs ORDER BY id DESC LIMIT 12`),
        ]);

        const c = countsRes.rows[0]!;
        sendJson(res, 200, {
          counts: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Number(v)])),
          sources: sourcesRes.rows.map((s) => ({
            id: Number(s.id),
            name: s.name,
            sourceType: s.source_type,
            credibilityTier: s.credibility_tier,
            roleLabel: s.role_label,
            enabled: s.enabled,
            itemCount: Number(s.item_count),
          })),
          ingestRuns: runsRes.rows.map((r) => ({
            id: Number(r.id),
            mode: r.mode,
            status: r.status,
            startedAt: r.started_at,
            finishedAt: r.finished_at,
            itemsFetched: r.items_fetched,
            itemsInserted: r.items_inserted,
            itemsDeduped: r.items_deduped,
            chunksCreated: r.chunks_created,
            errorSummary: r.error_summary,
          })),
        });
        return;
      }

      // 3. Companies list
      if (method === "GET" && pathname === "/api/companies") {
        const rows = await pool.query<{
          id: string;
          ticker: string;
          name: string;
          is_public: boolean;
          sector_tags: string[];
          evidence_count: string;
          metric_count: string;
          signal_count: string;
          report_count: string;
        }>(`SELECT c.id, c.ticker, c.name, c.is_public, c.sector_tags,
                   (SELECT count(*) FROM evidence_chunks ec WHERE ec.company_id = c.id)::text AS evidence_count,
                   (SELECT count(*) FROM financial_metrics fm WHERE fm.company_id = c.id)::text AS metric_count,
                   (SELECT count(*) FROM signals sg WHERE sg.company_id = c.id)::text AS signal_count,
                   (SELECT count(*) FROM reports rp WHERE rp.company_id = c.id)::text AS report_count
            FROM companies c ORDER BY c.id ASC`);
        sendJson(res, 200, {
          companies: rows.rows.map((r) => ({
            id: Number(r.id),
            ticker: r.ticker,
            name: r.name,
            isPublic: r.is_public,
            sectorTags: r.sector_tags,
            evidenceCount: Number(r.evidence_count),
            metricCount: Number(r.metric_count),
            signalCount: Number(r.signal_count),
            reportCount: Number(r.report_count),
          })),
        });
        return;
      }

      // 4. Company workbench bundle: /api/company/:ticker
      const companyMatch = pathname.match(/^\/api\/company\/([A-Za-z0-9._-]+)$/);
      if (method === "GET" && companyMatch) {
        const ticker = companyMatch[1]!.toUpperCase();
        const asOfParam = parsedUrl.searchParams.get("as_of");
        const asOfDate = asOfParam ? parseUtcTimestamp(asOfParam, "as_of") : new Date();
        const company = await getCompanyByTicker(pool, ticker);
        if (!company) {
          sendJson(res, 404, { error: `Company ${ticker} not found` });
          return;
        }

        const [financials, evidence, people, signals, reportsRes, tracesRes] = await Promise.all([
          queryFinancialTrends(pool, { ticker, asOfDate, limit: 40 }),
          searchEvidence(pool, { ticker, asOfDate, limit: 30 }),
          getPeopleChanges(pool, { ticker, asOfDate, limit: 20 }),
          getSignals(pool, { ticker, asOfDate, limit: 20 }),
          pool.query<{
            id: string;
            as_of_date: string;
            model_id: string;
            prompt_version: string;
            markdown_content: string;
            report_path: string | null;
            verification_status: string;
            created_at: string;
            total_claims: number | null;
            cited_claims: number | null;
            citation_coverage: string | null;
            total_quotes: number | null;
            verified_quotes: number | null;
            quote_pass_rate: string | null;
            total_numbers: number | null;
            verified_numbers: number | null;
            numeric_pass_rate: string | null;
            tier_violations: number | null;
            blocked_samples: unknown;
          }>(
            `SELECT r.id, r.as_of_date::text, r.model_id, r.prompt_version, r.markdown_content, r.report_path,
                    r.verification_status, r.created_at::text,
                    v.total_claims, v.cited_claims, v.citation_coverage::text,
                    v.total_quotes, v.verified_quotes, v.quote_pass_rate::text,
                    v.total_numbers, v.verified_numbers, v.numeric_pass_rate::text,
                    v.tier_violations, v.blocked_samples
             FROM reports r
             LEFT JOIN LATERAL (
               SELECT * FROM verification_logs vl WHERE vl.report_id = r.id ORDER BY vl.id DESC LIMIT 1
             ) v ON true
             WHERE r.company_id = $1 AND r.as_of_date <= $2::timestamptz
             ORDER BY r.id DESC LIMIT 6`,
            [company.id, asOfDate.toISOString()],
          ),
          pool.query<{
            id: string;
            run_id: string;
            report_id: string | null;
            tool_name: string;
            input_args: unknown;
            effective_args: unknown;
            output_chars: number;
            latency_ms: number;
            is_error: boolean;
            blocked_reason: string | null;
            created_at: string;
          }>(
            `SELECT id, run_id::text, report_id, tool_name, input_args, effective_args,
                    output_chars, latency_ms, is_error, blocked_reason, created_at::text
             FROM tool_traces
             WHERE (effective_args->>'company' = $1 OR input_args->>'company' = $1 OR report_id IN (SELECT id FROM reports WHERE company_id = $2))
             ORDER BY id DESC LIMIT 40`,
            [ticker, company.id],
          ),
        ]);

        sendJson(res, 200, {
          company,
          asOfDate: asOfDate.toISOString(),
          financials,
          evidence,
          people,
          signals,
          reports: reportsRes.rows.map((r) => ({
            id: Number(r.id),
            asOfDate: r.as_of_date,
            modelId: r.model_id,
            promptVersion: r.prompt_version,
            title: `${company.ticker} Research (${r.as_of_date.slice(0, 10)})`,
            markdownContent: r.markdown_content,
            reportPath: r.report_path,
            verificationStatus: r.verification_status,
            createdAt: r.created_at,
            verification:
              r.total_claims !== null
                ? {
                    totalClaims: r.total_claims,
                    citedClaims: r.cited_claims,
                    citationCoverage: r.citation_coverage !== null ? Number(r.citation_coverage) : 1,
                    totalQuotes: r.total_quotes,
                    verifiedQuotes: r.verified_quotes,
                    quotePassRate: r.quote_pass_rate !== null ? Number(r.quote_pass_rate) : 1,
                    totalNumbers: r.total_numbers,
                    verifiedNumbers: r.verified_numbers,
                    numericPassRate: r.numeric_pass_rate !== null ? Number(r.numeric_pass_rate) : 1,
                    tierViolations: r.tier_violations ?? 0,
                    blockedSamples: Array.isArray(r.blocked_samples) ? r.blocked_samples : [],
                  }
                : null,
          })),
          toolTraces: tracesRes.rows.map((t) => ({
            id: Number(t.id),
            runId: t.run_id,
            reportId: t.report_id ? Number(t.report_id) : null,
            toolName: t.tool_name,
            inputArgs: t.input_args,
            effectiveArgs: t.effective_args,
            outputChars: t.output_chars,
            latencyMs: t.latency_ms,
            isError: t.is_error,
            blockedReason: t.blocked_reason,
            createdAt: t.created_at,
          })),
        });
        return;
      }

      // 5. Context Builder Visualization: /api/context/:ticker
      const contextMatch = pathname.match(/^\/api\/context\/([A-Za-z0-9._-]+)$/);
      if (method === "GET" && contextMatch) {
        const ticker = contextMatch[1]!.toUpperCase();
        const asOfParam = parsedUrl.searchParams.get("as_of");
        const asOfDate = asOfParam ? parseUtcTimestamp(asOfParam, "as_of") : new Date();
        const company = await getCompanyByTicker(pool, ticker);
        if (!company) {
          sendJson(res, 404, { error: `Company ${ticker} not found` });
          return;
        }

        const [persistedSnapshot, liveCompiled] = await Promise.all([
          compiler.getLatestSnapshot(company.id, asOfDate),
          compiler.compile({
            runId: randomUUID(),
            company,
            asOfDate,
            budgetChars: config.maxContextChars,
          }),
        ]);

        sendJson(res, 200, {
          company,
          asOfDate: asOfDate.toISOString(),
          persistedSnapshot,
          livePreview: {
            promptVersion: liveCompiled.promptVersion,
            metrics: liveCompiled.metrics,
            layers: [
              { key: "system", label: "System Prompt & Report Contract", chars: liveCompiled.metrics.systemChars },
              { key: "memory", label: "Episodic & Semantic Memory", chars: liveCompiled.metrics.memoryChars },
              { key: "financial", label: "SQL Financials & Signals", chars: liveCompiled.metrics.financialChars },
              { key: "evidence", label: "Ranked Evidence Pool", chars: liveCompiled.metrics.evidenceChars },
            ],
            retainedChunks: liveCompiled.retainedEvidence.map((e) => ({
              chunkId: e.chunkId,
              sourceName: e.sourceName,
              sourceType: e.sourceType,
              credibilityTier: e.credibilityTier,
              publishedAt: e.publishedAt,
              contextScore: e.contextScore,
              locationRef: e.locationRef,
              preview: e.quoteText.slice(0, 220),
            })),
          },
        });
        return;
      }

      // 6. Memory System Visualization: /api/memory/:ticker
      const memoryMatch = pathname.match(/^\/api\/memory\/([A-Za-z0-9._-]+)$/);
      if (method === "GET" && memoryMatch) {
        const ticker = memoryMatch[1]!.toUpperCase();
        const asOfParam = parsedUrl.searchParams.get("as_of");
        const asOfDate = asOfParam ? parseUtcTimestamp(asOfParam, "as_of") : new Date();
        const company = await getCompanyByTicker(pool, ticker);
        if (!company) {
          sendJson(res, 404, { error: `Company ${ticker} not found` });
          return;
        }

        const [bundle, workingSessions] = await Promise.all([
          memoryService.loadIsolated(company.id, asOfDate),
          inspectWorkingSessions(sessionsDir, ticker),
        ]);

        sendJson(res, 200, {
          company,
          asOfDate: asOfDate.toISOString(),
          workingSessions,
          episodic: bundle.episodic,
          semantic: bundle.semantic,
          credibilityOverrides: Object.fromEntries(bundle.credibilityOverrides.entries()),
          filterRules: bundle.filterRules,
        });
        return;
      }

      // 7. Interactive Agent Chat SSE: POST /api/chat
      if (method === "POST" && pathname === "/api/chat") {
        const body = await readJsonBody(req);
        const ticker = String(body.ticker ?? "NVDA").toUpperCase();
        const prompt = String(body.prompt ?? "").trim();
        const asOfDate =
          typeof body.as_of === "string" && body.as_of.trim()
            ? parseUtcTimestamp(body.as_of, "as_of")
            : new Date();
        const sessionId =
          typeof body.sessionId === "string" && body.sessionId.trim() ? body.sessionId.trim() : undefined;

        if (!prompt) {
          sendJson(res, 400, { error: "prompt is required" });
          return;
        }

        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "Access-Control-Allow-Origin": "*",
        });

        const sendSse = (event: string, data: unknown) => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        try {
          const result = await runResearchSession({
            pool,
            config,
            ticker,
            asOfDate,
            mode: "chat",
            prompt,
            sessionId,
            sessionsDir,
            onEvent: (evt) => sendSse(evt.type, evt.data),
          });
          sendSse("complete", {
            runId: result.runId,
            sessionId: result.sessionId,
            snapshotId: result.snapshotId,
            markdown: result.markdown,
            workingState: result.workingState,
            activeTools: result.activeTools,
          });
        } catch (err) {
          sendSse("error", { message: redactSecrets(err instanceof Error ? err.message : String(err), [config.llmApiKey, config.databaseUrl]) });
        } finally {
          res.end();
        }
        return;
      }

      // 8. Actions: ingest / signals / report
      if (method === "POST" && pathname === "/api/actions/ingest") {
        const body = await readJsonBody(req);
        const tickers = Array.isArray(body.tickers) ? body.tickers.map(String) : undefined;
        const sourceTypes = Array.isArray(body.sources) ? body.sources.map(String) : undefined;
        const since = typeof body.since === "string" ? parseUtcTimestamp(body.since, "since") : undefined;
        const summary = await runIngestion(pool, {
          tickers,
          sourceTypes,
          since,
          secUserAgent: config.secUserAgent,
        });
        sendJson(res, 200, summary);
        return;
      }

      if (method === "POST" && pathname === "/api/actions/signals") {
        const body = await readJsonBody(req);
        const ticker = String(body.ticker ?? "NVDA").toUpperCase();
        const asOfDate =
          typeof body.as_of === "string" && body.as_of.trim()
            ? parseUtcTimestamp(body.as_of, "as_of")
            : new Date();
        const signals = await detectSignals(pool, { ticker, asOfDate });
        sendJson(res, 200, { ticker, asOfDate: asOfDate.toISOString(), signals });
        return;
      }

      if (method === "POST" && pathname === "/api/actions/report") {
        const body = await readJsonBody(req);
        const ticker = String(body.ticker ?? "NVDA").toUpperCase();
        const asOfDate =
          typeof body.as_of === "string" && body.as_of.trim()
            ? parseUtcTimestamp(body.as_of, "as_of")
            : new Date();
        const result = await runResearchSession({
          pool,
          config,
          ticker,
          asOfDate,
          mode: "report",
        });
        sendJson(res, 200, {
          runId: result.runId,
          reportId: result.reportId,
          snapshotId: result.snapshotId,
          ticker: result.ticker,
          asOfDate: result.asOfDate,
          verification: result.verification,
          markdown: result.markdown,
        });
        return;
      }

      // 9. Static Bauhaus SPA serving from apps/web/dist
      if (method === "GET" && existsSync(webDistDir)) {
        const safeRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const resolved = path.resolve(webDistDir, safeRel);
        if (resolved.startsWith(path.resolve(webDistDir)) && existsSync(resolved)) {
          const ext = path.extname(resolved).toLowerCase();
          const data = await readFile(resolved);
          res.writeHead(200, { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" });
          res.end(data);
          return;
        }
        const indexHtml = path.join(webDistDir, "index.html");
        if (!pathname.startsWith("/api/") && existsSync(indexHtml)) {
          const data = await readFile(indexHtml);
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(data);
          return;
        }
      }

      sendJson(res, 404, { error: `Route not found: ${method} ${pathname}` });
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err), [
        config.llmApiKey,
        config.databaseUrl,
      ]);
      sendJson(res, 500, { error: msg });
    }
  });
}

// Direct entrypoint when run via `pnpm api`
const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.normalize("src/interfaces/api/server.ts"));
if (isMain) {
  const cfg = loadConfig();
  const pool = createPool(cfg.databaseUrl);
  const server = createApiServer({ pool, config: cfg });
  server.listen(cfg.webPort, "127.0.0.1", () => {
    console.log(`Invest Research API listening on http://127.0.0.1:${cfg.webPort}`);
  });
  process.on("SIGINT", async () => {
    server.close();
    await pool.end();
    process.exit(0);
  });
}
