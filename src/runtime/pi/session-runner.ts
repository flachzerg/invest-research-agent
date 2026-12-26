import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type AgentSessionEvent,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import type { Pool } from "pg";
import type { AppConfig } from "../../config.js";
import { ContextCompiler, type ContextPackage } from "../../modules/context-builder/compiler.js";
import { getCompanyByTicker } from "../../modules/data-engine/storage/queries.js";
import { MemoryService, WorkingMemory } from "../../modules/memory/index.js";
import { createDomainTools } from "../../modules/tools/definitions.js";
import { TemporalGuardrailService } from "../../modules/tools/guardrails.js";
import { verifyAndFinalizeReport, type VerificationSummary } from "../../modules/verifier/verifier.js";
import { createContextMemoryExtension } from "./extensions/context-memory.js";
import { createResearchToolsExtension } from "./extensions/research-tools.js";
import { createTemporalGuardrailExtension } from "./extensions/temporal-guardrail.js";
import { createVerifierLifecycleExtension } from "./extensions/verifier-lifecycle.js";
import { createConfiguredModelRuntime, formatLlmError } from "./provider.js";

export interface RuntimeStreamEvent {
  type: "delta" | "tool_start" | "tool_end" | "guardrail_block" | "context_compiled" | "done" | "error";
  data: Record<string, unknown>;
}

export interface RunResearchSessionOptions {
  pool: Pool;
  config: AppConfig;
  ticker: string;
  asOfDate: Date;
  mode: "report" | "chat";
  prompt?: string;
  sessionId?: string;
  outputPath?: string;
  promptsDir?: string;
  sessionsDir?: string;
  maxToolCalls?: number;
  onEvent?: (event: RuntimeStreamEvent) => void;
  /** Optional dependency injection for tests */
  modelRuntimeOverride?: { modelRuntime: ModelRuntime; model: Model<Api> };
}

export interface RunResearchSessionResult {
  runId: string;
  sessionId: string;
  ticker: string;
  asOfDate: string;
  mode: "report" | "chat";
  activeTools: string[];
  snapshotId: number | null;
  contextPackage: ContextPackage | null;
  markdown: string;
  reportId: number | null;
  verification: VerificationSummary | null;
  workingState: ReturnType<WorkingMemory["snapshot"]>;
}

function extractTextFromAssistantMessage(msg: { role?: string; content?: unknown } | undefined): string {
  if (!msg || msg.role !== "assistant") return "";
  if (typeof msg.content === "string") return msg.content.trim();
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((part) =>
        part && typeof part === "object" && (part as { type?: string }).type === "text"
          ? String((part as { text?: unknown }).text ?? "")
          : "",
      )
      .join("\n")
      .trim();
  }
  return "";
}

/**
 * Thin Pi headless session orchestrator:
 * - Boots createAgentSession({ noTools: "builtin" }) so coding tools (bash/read/edit/write) are never active.
 * - Wires the 4 official extensions connecting our 5 independent domain modules.
 * - Supports both structured fundamental report generation (with Verifier + Episodic Memory writeback)
 *   and interactive multi-turn chat persisted in Pi's JSONL session tree.
 */
export async function runResearchSession(
  options: RunResearchSessionOptions,
): Promise<RunResearchSessionResult> {
  const { pool, config, asOfDate, mode, onEvent } = options;
  const ticker = options.ticker.toUpperCase();
  const company = await getCompanyByTicker(pool, ticker);
  if (!company) {
    throw new Error(`Company "${ticker}" not found in PostgreSQL. Run db:migrate first.`);
  }

  const runId = randomUUID();
  const cwd = process.cwd();
  const sessionsDir = options.sessionsDir ?? path.join(cwd, ".sessions");
  const sessionId = options.sessionId ?? `${ticker.toLowerCase()}-${mode}-${runId.slice(0, 8)}`;

  const { modelRuntime, model } =
    options.modelRuntimeOverride ?? (await createConfiguredModelRuntime(config));

  const memoryService = new MemoryService(pool);
  const loadedMemory = await memoryService.loadIsolated(company.id, asOfDate);
  const workingMemory = new WorkingMemory(runId, ticker, asOfDate);
  const guardrails = new TemporalGuardrailService(pool, runId, asOfDate);
  const compiler = new ContextCompiler(pool);
  const domainTools = createDomainTools({
    pool,
    defaultTicker: ticker,
    asOfDate,
    guardrails,
    memory: loadedMemory,
  });

  let latestSnapshotId: number | null = null;
  let latestContextPackage: ContextPackage | null = null;

  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: true, maxRetries: 2 },
  });

  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir: path.join(cwd, ".pi-agent"),
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [
      createResearchToolsExtension(domainTools),
      createTemporalGuardrailExtension({
        guardrails,
        workingMemory,
        onGuardrailBlock: (toolName, reason) =>
          onEvent?.({ type: "guardrail_block", data: { toolName, reason } }),
      }),
      createContextMemoryExtension({
        compiler,
        company,
        asOfDate,
        runId,
        mode,
        workingMemory,
        maxContextChars: config.maxContextChars,
        promptsDir: options.promptsDir,
        onCompiled: (pkg, snapshotId) => {
          latestSnapshotId = snapshotId;
          latestContextPackage = pkg;
          onEvent?.({
            type: "context_compiled",
            data: { snapshotId, metrics: pkg.metrics, retainedCount: pkg.retainedEvidence.length },
          });
        },
      }),
      createVerifierLifecycleExtension({
        mode,
        workingMemory,
        maxToolCalls: options.maxToolCalls ?? (mode === "report" ? 14 : 10),
        promptsDir: options.promptsDir,
      }),
    ],
  });
  await resourceLoader.reload();

  let sessionManager: SessionManager;
  if (mode === "chat") {
    await mkdir(sessionsDir, { recursive: true });
    const safeFile = sessionId.replace(/[^a-zA-Z0-9_-]/g, "_");
    sessionManager = SessionManager.open(path.join(sessionsDir, `${safeFile}.jsonl`), sessionsDir);
  } else {
    sessionManager = SessionManager.inMemory(cwd);
  }

  const { session } = await createAgentSession({
    cwd,
    agentDir: path.join(cwd, ".pi-agent"),
    model,
    thinkingLevel: "off",
    modelRuntime,
    resourceLoader,
    sessionManager,
    settingsManager,
    noTools: "builtin",
  });

  const activeTools = session.getActiveToolNames();

  const unsubscribe = session.subscribe((evt: AgentSessionEvent) => {
    if (evt.type === "message_update") {
      const ame = evt.assistantMessageEvent;
      if (ame.type === "text_delta" && ame.delta) {
        onEvent?.({ type: "delta", data: { text: ame.delta } });
      }
    } else if (evt.type === "tool_execution_start") {
      onEvent?.({
        type: "tool_start",
        data: { toolCallId: evt.toolCallId, toolName: evt.toolName, args: evt.args },
      });
    } else if (evt.type === "tool_execution_end") {
      onEvent?.({
        type: "tool_end",
        data: {
          toolCallId: evt.toolCallId,
          toolName: evt.toolName,
          isError: evt.isError,
          durationMs: evt.durationMs ?? 0,
        },
      });
    }
  });

  const userPrompt =
    options.prompt?.trim() ||
    `请针对 ${company.name} (${company.ticker})，在严格时间截断 as_of_date = ${asOfDate.toISOString()} 下，调用工具核验最新财务趋势、关键信号、领导层与人才动态、多源证据及估值情景，并撰写一份完整的可核验基本面投研报告。`;

  let reportId: number | null = null;
  let verification: VerificationSummary | null = null;
  let finalMarkdown = "";

  try {
    const promptStartIdx = session.messages.length;
    try {
      await session.prompt(userPrompt);
    } catch (err) {
      const safeMsg = formatLlmError(err, config);
      onEvent?.({ type: "error", data: { message: safeMsg } });
      throw new Error(safeMsg);
    }

    // Scope extraction strictly to the final assistant message produced by THIS prompt turn
    // so an empty or errored final turn can never fall back to an earlier draft or prior chat reply.
    const currentTurnMessages = (session.messages as Array<Record<string, unknown>>).slice(promptStartIdx);
    const lastAssistant = [...currentTurnMessages].reverse().find((m) => m?.role === "assistant");
    const rawMarkdown = extractTextFromAssistantMessage(lastAssistant);
    if (!lastAssistant || lastAssistant.stopReason === "error" || rawMarkdown.length === 0) {
      const providerErr =
        typeof lastAssistant?.errorMessage === "string" && lastAssistant.errorMessage.trim()
          ? formatLlmError(new Error(lastAssistant.errorMessage), config)
          : "LLM provider returned an empty final response with no report content.";
      onEvent?.({ type: "error", data: { message: providerErr } });
      throw new Error(`Research session failed (${model.provider}/${model.id}): ${providerErr}`);
    }
    finalMarkdown = rawMarkdown;

    if (mode === "report") {
      const compiledPkg = latestContextPackage as ContextPackage | null;
      const reportPath =
        options.outputPath ??
        path.posix.join("reports", `${company.ticker}_${asOfDate.toISOString().slice(0, 10)}.md`);
      const persistedReportPath = path.isAbsolute(reportPath)
        ? path.relative(cwd, reportPath).split(path.sep).join("/")
        : reportPath.split(path.sep).join("/");

      const insertRes = await pool.query<{ id: string }>(
        `INSERT INTO reports (company_id, as_of_date, model_id, prompt_version, markdown_content, report_path, verification_status)
         VALUES ($1, $2::timestamptz, $3, $4, $5, $6, 'pending')
         RETURNING id`,
        [
          company.id,
          asOfDate.toISOString(),
          `${model.provider}/${model.id}`,
          compiledPkg?.promptVersion ?? "v2.0",
          rawMarkdown,
          persistedReportPath,
        ],
      );
      reportId = Number(insertRes.rows[0]!.id);

      await Promise.all([
        guardrails.attachReportIdToTraces(reportId),
        compiler.attachReportId(runId, reportId),
      ]);

      verification = await verifyAndFinalizeReport(pool, {
        reportId,
        outputPath: path.isAbsolute(reportPath) ? reportPath : path.resolve(cwd, reportPath),
      });
      finalMarkdown = verification.finalMarkdown;

      await memoryService.recordEpisodicFromReport({
        companyId: company.id,
        reportId,
        asOfDate,
        markdown: finalMarkdown,
        watchedSignals: (compiledPkg?.signals ?? []).map((s) => s.signalType),
      });
    }
  } finally {
    unsubscribe();
    session.dispose();
    if (!options.modelRuntimeOverride) {
      modelRuntime.dispose();
    }
  }

  const result: RunResearchSessionResult = {
    runId,
    sessionId,
    ticker,
    asOfDate: asOfDate.toISOString(),
    mode,
    activeTools,
    snapshotId: latestSnapshotId,
    contextPackage: latestContextPackage,
    markdown: finalMarkdown,
    reportId,
    verification,
    workingState: workingMemory.snapshot(),
  };

  onEvent?.({
    type: "done",
    data: {
      runId,
      sessionId,
      reportId,
      snapshotId: latestSnapshotId,
      verificationStatus: verification?.verificationStatus ?? null,
    },
  });

  return result;
}
