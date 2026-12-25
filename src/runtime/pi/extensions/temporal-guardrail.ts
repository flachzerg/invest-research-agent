import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import { truncateToolOutputText } from "../../../modules/context-builder/ranker.js";
import type { FinancialQueryResult } from "../../../modules/data-engine/storage/queries.js";
import type { WorkingMemory } from "../../../modules/memory/working.js";
import type { TemporalGuardrailService } from "../../../modules/tools/guardrails.js";

export interface TemporalGuardrailExtensionOptions {
  guardrails: TemporalGuardrailService;
  workingMemory: WorkingMemory;
  perToolResultCap?: number;
  onGuardrailBlock?: (toolName: string, reason: string) => void;
}

function extractTextFromContent(content: unknown): string {
  if (!Array.isArray(content)) return typeof content === "string" ? content : "";
  return content
    .map((part) => {
      if (part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string") {
        return (part as { text: string }).text;
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

/**
 * Official Pi extension enforcing point-in-time temporal guardrails,
 * structural tool-result truncation, Working Memory updates via session entries,
 * and immutable tool_traces persistence for every finalized call.
 */
export function createTemporalGuardrailExtension(
  options: TemporalGuardrailExtensionOptions,
): InlineExtension {
  const { guardrails, workingMemory, perToolResultCap = 6_000, onGuardrailBlock } = options;

  return {
    name: "temporal-guardrail",
    factory(pi: ExtensionAPI): void {
      pi.on("tool_call", async (event) => {
        const rawInput =
          event.input && typeof event.input === "object" && !Array.isArray(event.input)
            ? (event.input as Record<string, unknown>)
            : {};

        const decision = await guardrails.validateTemporalArgs(event.toolCallId, event.toolName, rawInput);
        if (!decision.allowed) {
          const reason = decision.reason ?? "Blocked by temporal guardrail";
          onGuardrailBlock?.(event.toolName, reason);
          return { block: true, reason };
        }
        return undefined;
      });

      pi.on("tool_result", (event, ctx) => {
        workingMemory.toolCallCount += 1;

        const details = event.details as { structuredOutput?: unknown } | undefined;
        const structured = details?.structuredOutput;
        if (!event.isError && structured && typeof structured === "object") {
          if (event.toolName === "search_evidence" && "evidence" in structured) {
            const evs = (structured as { evidence?: Array<{ chunkId?: number }> }).evidence ?? [];
            workingMemory.recordChunkIds(
              evs.map((e) => Number(e.chunkId)).filter((id) => Number.isInteger(id) && id > 0),
            );
          } else if (event.toolName === "query_financials") {
            workingMemory.recordFinancials(structured as FinancialQueryResult);
          } else if (event.toolName === "run_valuation_model") {
            workingMemory.recordValuation(structured);
          }
        }

        // Persist branch-aware Working Memory checkpoint into Pi's append-only JSONL session tree
        const leafId = ctx.sessionManager.getLeafId() ?? undefined;
        pi.appendEntry("research_working_state", workingMemory.snapshot(leafId));

        // Structurally truncate oversized text payloads before returning to the LLM
        let modified = false;
        const nextContent = event.content.map((part) => {
          if (part.type === "text" && part.text.length > perToolResultCap) {
            modified = true;
            return { ...part, text: truncateToolOutputText(part.text, perToolResultCap) };
          }
          return part;
        });

        if (modified) {
          return { content: nextContent, details: event.details };
        }
        return undefined;
      });

      pi.on("tool_execution_end", async (event) => {
        const resultObj = event.result as
          | { content?: unknown; details?: { structuredOutput?: unknown } }
          | undefined;
        const outputText = extractTextFromContent(resultObj?.content);
        await guardrails.finalizeTrace({
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          fallbackArgs: {},
          outputText,
          isError: event.isError,
          fallbackDetails: resultObj?.details?.structuredOutput ?? null,
        });
      });
    },
  };
}
