import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import { loadPromptTemplate } from "../../../modules/context-builder/templates.js";
import type { WorkingMemory } from "../../../modules/memory/working.js";
import { parseReportMarkdown } from "../../../modules/verifier/parser.js";

export interface VerifierLifecycleExtensionOptions {
  mode: "report" | "chat";
  workingMemory: WorkingMemory;
  maxToolCalls?: number;
  promptsDir?: string;
}

function extractLastAssistantText(messages: ReadonlyArray<{ role?: string; content?: unknown }>): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== "assistant") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) {
      const text = m.content
        .map((p) =>
          p && typeof p === "object" && (p as { type?: string }).type === "text"
            ? String((p as { text?: unknown }).text ?? "")
            : "",
        )
        .join("\n")
        .trim();
      if (text.length > 0) return text;
    }
  }
  return "";
}

/**
 * Official Pi extension governing bounded convergence and report pre-settlement checks:
 * - Steers synthesis once tool-call budget is reached.
 * - On `agent_before_settle` in report mode, runs at most one bounded self-repair turn
 *   if the draft lacks citations or structured claim annotations.
 */
export function createVerifierLifecycleExtension(
  options: VerifierLifecycleExtensionOptions,
): InlineExtension {
  const { mode, workingMemory, maxToolCalls = 14, promptsDir } = options;
  let budgetNudgeSent = false;
  let repairAttempted = false;

  return {
    name: "verifier-lifecycle",
    factory(pi: ExtensionAPI): void {
      pi.on("turn_end", (event) => {
        if (event.outcome !== "completed") return undefined;
        if (!budgetNudgeSent && workingMemory.toolCallCount >= maxToolCalls) {
          budgetNudgeSent = true;
          return {
            entries: [
              {
                type: "custom_message",
                customType: "research_budget_convergence",
                display: false,
                content:
                  "Tool research budget is complete. Synthesize your final well-cited analysis now using the evidence chunks, financials, and valuation outputs already collected.",
              },
            ],
            continue: true,
          };
        }
        return undefined;
      });

      pi.on("agent_before_settle", async (event) => {
        if (mode !== "report") return undefined;
        if (event.outcome !== "completed" || repairAttempted) return undefined;

        const draft = extractLastAssistantText(event.context.contextMessages as any);
        if (!draft) return undefined;

        const parsed = parseReportMarkdown(draft);
        const issues: string[] = [];

        const nonAbstainClaims = parsed.claims.filter((c) => !c.isAbstain);
        const uncitedClaims = nonAbstainClaims.filter((c) => c.citations.length === 0);

        if (draft.length < 400) {
          issues.push("Draft is too brief; provide complete structured sections grounded in tool outputs.");
        }
        if (nonAbstainClaims.length > 0 && uncitedClaims.length > Math.ceil(nonAbstainClaims.length * 0.2)) {
          issues.push(
            `${uncitedClaims.length} of ${nonAbstainClaims.length} factual claims lack explicit [ev:<id>], [fin:<id>], or [val:<case>] citations.`,
          );
        }

        if (issues.length === 0) return undefined;

        repairAttempted = true;
        const repairPrompt = await loadPromptTemplate(
          "self-repair",
          {
            issues_summary: issues.map((item, idx) => `${idx + 1}. ${item}`).join("\n"),
          },
          promptsDir,
        );

        return {
          entries: [
            {
              type: "custom_message",
              customType: "research_self_repair",
              display: false,
              content: repairPrompt,
            },
          ],
          continue: true,
        };
      });
    },
  };
}
