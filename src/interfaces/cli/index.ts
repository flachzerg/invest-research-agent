import { Command } from "commander";
import { loadConfig, parseUtcTimestamp, redactSecrets } from "../../config.js";
import { runIngestion } from "../../modules/data-engine/ingestion/runner.js";
import { detectSignals } from "../../modules/data-engine/signals/detector.js";
import { runMigrations } from "../../modules/data-engine/storage/migrate.js";
import { createPool } from "../../modules/data-engine/storage/pool.js";
import { verifyAndFinalizeReport } from "../../modules/verifier/verifier.js";
import { runResearchSession } from "../../runtime/pi/session-runner.js";

function parseListFlag(values: string[] | undefined): string[] | undefined {
  if (!values || values.length === 0) return undefined;
  const list = values
    .flatMap((v) => v.split(/[,\s]+/))
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : undefined;
}

function collectList(val: string, prev: string[]): string[] {
  return prev.concat(val);
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const program = new Command();

  program
    .name("invest-research")
    .description("US Tech Fundamental Research Agent CLI (PostgreSQL 16 + Pi Extensions)")
    .version("0.2.0");

  program
    .command("db:migrate")
    .description("Run PostgreSQL migrations and seed companies, sources, and baseline semantic memory")
    .action(async () => {
      const pool = createPool(cfg.databaseUrl);
      try {
        const applied = await runMigrations(pool);
        console.log(JSON.stringify({ ok: true, applied }, null, 2));
      } finally {
        await pool.end();
      }
    });

  program
    .command("ingest")
    .description("Run idempotent multi-source ingestion into PostgreSQL")
    .option("--companies <tickers...>", "Comma/space separated tickers", collectList, [])
    .option("--sources <types...>", "Comma/space separated source types", collectList, [])
    .option("--since <date>", "Incremental start date (YYYY-MM-DD or ISO-8601 UTC)")
    .option("--mode <mode>", "incremental | full", "incremental")
    .action(async (opts: { companies: string[]; sources: string[]; since?: string; mode: string }) => {
      const pool = createPool(cfg.databaseUrl);
      try {
        const since = opts.since ? parseUtcTimestamp(opts.since, "since") : undefined;
        const summary = await runIngestion(pool, {
          tickers: parseListFlag(opts.companies),
          sourceTypes: parseListFlag(opts.sources),
          since,
          mode: opts.mode === "full" ? "full" : "incremental",
          secUserAgent: cfg.secUserAgent,
        });
        console.log(JSON.stringify(summary, null, 2));
      } finally {
        await pool.end();
      }
    });

  program
    .command("signals")
    .description("Run deterministic cross-source signal detection at as_of_date")
    .option("--companies <tickers...>", "Comma/space separated tickers", collectList, [])
    .option("--as-of <date>", "Point-in-time UTC cutoff (YYYY-MM-DD or ISO-8601)", new Date().toISOString())
    .action(async (opts: { companies: string[]; asOf: string }) => {
      const pool = createPool(cfg.databaseUrl);
      try {
        const asOfDate = parseUtcTimestamp(opts.asOf, "as_of");
        let tickers = parseListFlag(opts.companies);
        if (!tickers) {
          const res = await pool.query<{ ticker: string }>("SELECT ticker FROM companies ORDER BY id");
          tickers = res.rows.map((r) => r.ticker);
        }
        const results: Record<string, unknown> = {};
        for (const t of tickers) {
          results[t.toUpperCase()] = await detectSignals(pool, { ticker: t.toUpperCase(), asOfDate });
        }
        console.log(JSON.stringify({ asOfDate: asOfDate.toISOString(), results }, null, 2));
      } finally {
        await pool.end();
      }
    });

  program
    .command("report")
    .description("Generate and verify a single-company fundamental research report via Pi headless runtime")
    .requiredOption("--company <ticker>", "Company ticker (e.g., NVDA, OPENAI)")
    .option("--as-of <date>", "Point-in-time UTC cutoff", new Date().toISOString())
    .option("--output <path>", "Output Markdown file path")
    .action(async (opts: { company: string; asOf: string; output?: string }) => {
      const pool = createPool(cfg.databaseUrl);
      try {
        const asOfDate = parseUtcTimestamp(opts.asOf, "as_of");
        const res = await runResearchSession({
          pool,
          config: cfg,
          ticker: opts.company.toUpperCase(),
          asOfDate,
          mode: "report",
          outputPath: opts.output,
          onEvent: (evt) => {
            if (evt.type === "tool_start") {
              process.stderr.write(`[tool] ${String(evt.data.toolName)}\n`);
            } else if (evt.type === "guardrail_block") {
              process.stderr.write(`[guardrail] blocked ${String(evt.data.toolName)}: ${String(evt.data.reason)}\n`);
            }
          },
        });
        console.log(
          JSON.stringify(
            {
              runId: res.runId,
              reportId: res.reportId,
              snapshotId: res.snapshotId,
              ticker: res.ticker,
              asOfDate: res.asOfDate,
              activeTools: res.activeTools,
              reportPath: res.verification?.reportPath ?? null,
              verificationStatus: res.verification?.verificationStatus ?? null,
              citationCoverage: res.verification?.citationCoverage ?? null,
              quotePassRate: res.verification?.quotePassRate ?? null,
              numericPassRate: res.verification?.numericPassRate ?? null,
              tierViolations: res.verification?.tierViolations ?? null,
            },
            null,
            2,
          ),
        );
      } finally {
        await pool.end();
      }
    });

  program
    .command("verify")
    .description("Re-run deterministic verification on an existing report row")
    .requiredOption("--report-id <id>", "Report database ID")
    .option("--output <path>", "Optional output Markdown path")
    .action(async (opts: { reportId: string; output?: string }) => {
      const pool = createPool(cfg.databaseUrl);
      try {
        const id = Number(opts.reportId);
        if (!Number.isInteger(id) || id <= 0) throw new Error(`Invalid --report-id: ${opts.reportId}`);
        const summary = await verifyAndFinalizeReport(pool, { reportId: id, outputPath: opts.output });
        console.log(
          JSON.stringify(
            {
              reportId: summary.reportId,
              verificationLogId: summary.verificationLogId,
              verificationStatus: summary.verificationStatus,
              totalClaims: summary.totalClaims,
              citedClaims: summary.citedClaims,
              citationCoverage: summary.citationCoverage,
              totalQuotes: summary.totalQuotes,
              verifiedQuotes: summary.verifiedQuotes,
              quotePassRate: summary.quotePassRate,
              totalNumbers: summary.totalNumbers,
              verifiedNumbers: summary.verifiedNumbers,
              numericPassRate: summary.numericPassRate,
              tierViolations: summary.tierViolations,
              reportPath: summary.reportPath,
              blockedSamplesCount: summary.blockedSamples.length,
            },
            null,
            2,
          ),
        );
      } finally {
        await pool.end();
      }
    });

  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    console.error(redactSecrets(raw, [cfg.llmApiKey, cfg.databaseUrl]));
    process.exitCode = 1;
  }
}

void main();
