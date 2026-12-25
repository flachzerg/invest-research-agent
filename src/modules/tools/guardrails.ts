import type { Pool } from "pg";
import { parseUtcTimestamp } from "../../config.js";

export interface GuardrailDecision {
  allowed: boolean;
  reason?: string;
}

export class TemporalGuardrailService {
  private reportId: number | null = null;
  private readonly startTimes = new Map<string, { startedAt: number; rawArgs: unknown }>();
  private readonly effectiveByCall = new Map<
    string,
    { effectiveArgs: Record<string, unknown>; structuredOutput: unknown }
  >();

  constructor(
    private readonly pool: Pool,
    readonly runId: string,
    readonly asOfDate: Date,
  ) {}

  setReportId(reportId: number): void {
    this.reportId = reportId;
  }

  async attachReportIdToTraces(reportId: number): Promise<void> {
    this.reportId = reportId;
    await this.pool.query(
      "UPDATE tool_traces SET report_id = $1 WHERE run_id = $2::uuid AND report_id IS NULL",
      [reportId, this.runId],
    );
  }

  markStart(toolCallId: string, rawArgs: unknown): void {
    this.startTimes.set(toolCallId, { startedAt: Date.now(), rawArgs });
  }

  recordEffective(toolCallId: string, effectiveArgs: Record<string, unknown>, structuredOutput: unknown): void {
    this.effectiveByCall.set(toolCallId, { effectiveArgs, structuredOutput });
  }

  async validateTemporalArgs(
    toolCallId: string,
    toolName: string,
    rawArgs: Record<string, unknown>,
  ): Promise<GuardrailDecision> {
    this.markStart(toolCallId, rawArgs);
    const startedAt = this.startTimes.get(toolCallId)?.startedAt ?? Date.now();

    for (const field of ["as_of_date", "until"] as const) {
      const rawVal = rawArgs[field];
      if (typeof rawVal === "string" && rawVal.trim().length > 0) {
        let parsed: Date;
        try {
          parsed = parseUtcTimestamp(rawVal, "as_of");
        } catch (err) {
          const reason = `Temporal guardrail blocked ${toolName}: invalid ${field} "${rawVal}" (${err instanceof Error ? err.message : String(err)})`;
          await this.persistTrace({
            toolName,
            inputArgs: rawArgs,
            effectiveArgs: null,
            outputSummary: reason,
            outputChars: reason.length,
            structuredOutput: { blocked: true, reason },
            latencyMs: Date.now() - startedAt,
            isError: true,
            blockedReason: reason,
          });
          this.startTimes.delete(toolCallId);
          return { allowed: false, reason };
        }

        if (parsed.getTime() > this.asOfDate.getTime()) {
          const reason = `Temporal guardrail blocked ${toolName}: requested ${field}=${parsed.toISOString()} exceeds session as_of_date=${this.asOfDate.toISOString()}`;
          await this.persistTrace({
            toolName,
            inputArgs: rawArgs,
            effectiveArgs: null,
            outputSummary: reason,
            outputChars: reason.length,
            structuredOutput: {
              blocked: true,
              reason,
              field,
              requested: parsed.toISOString(),
              cutoff: this.asOfDate.toISOString(),
            },
            latencyMs: Date.now() - startedAt,
            isError: true,
            blockedReason: reason,
          });
          this.startTimes.delete(toolCallId);
          return { allowed: false, reason };
        }
      }
    }

    return { allowed: true };
  }

  async finalizeTrace(params: {
    toolCallId: string;
    toolName: string;
    fallbackArgs: unknown;
    outputText: string;
    isError: boolean;
    fallbackDetails?: unknown;
  }): Promise<void> {
    const startInfo = this.startTimes.get(params.toolCallId);
    this.startTimes.delete(params.toolCallId);
    const effInfo = this.effectiveByCall.get(params.toolCallId);
    this.effectiveByCall.delete(params.toolCallId);

    // If blocked already recorded trace during validateTemporalArgs, avoid duplicate trace
    if (!startInfo && !effInfo && params.isError && params.outputText.includes("Temporal guardrail blocked")) {
      return;
    }

    const latencyMs = startInfo ? Math.max(0, Date.now() - startInfo.startedAt) : 0;
    await this.persistTrace({
      toolName: params.toolName,
      inputArgs: startInfo?.rawArgs ?? params.fallbackArgs,
      effectiveArgs: effInfo?.effectiveArgs ?? params.fallbackArgs,
      outputSummary: params.outputText.slice(0, 2000),
      outputChars: params.outputText.length,
      structuredOutput: effInfo?.structuredOutput ?? params.fallbackDetails ?? null,
      latencyMs,
      isError: params.isError,
      blockedReason: null,
    });
  }

  private async persistTrace(row: {
    toolName: string;
    inputArgs: unknown;
    effectiveArgs: unknown;
    outputSummary: string;
    outputChars: number;
    structuredOutput: unknown;
    latencyMs: number;
    isError: boolean;
    blockedReason: string | null;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO tool_traces (
         run_id, report_id, tool_name, input_args, effective_args,
         output_summary, output_chars, structured_output, latency_ms, is_error, blocked_reason
       )
       VALUES ($1::uuid, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8::jsonb, $9, $10, $11)`,
      [
        this.runId,
        this.reportId,
        row.toolName,
        JSON.stringify(row.inputArgs ?? {}),
        row.effectiveArgs !== undefined ? JSON.stringify(row.effectiveArgs) : null,
        row.outputSummary,
        row.outputChars,
        row.structuredOutput !== undefined ? JSON.stringify(row.structuredOutput) : null,
        Math.max(0, Math.round(row.latencyMs)),
        row.isError,
        row.blockedReason,
      ],
    );
  }
}
