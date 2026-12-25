import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import type { ContextCompiler, ContextPackage } from "../../../modules/context-builder/compiler.js";
import type { CompanyRecord } from "../../../modules/data-engine/ingestion/types.js";
import type { WorkingMemory, WorkingMemoryState } from "../../../modules/memory/working.js";
import { pruneMessagesPreservingToolPairs } from "../windowing.js";

export interface ContextMemoryExtensionOptions {
  compiler: ContextCompiler;
  company: CompanyRecord;
  asOfDate: Date;
  runId: string;
  mode: "report" | "chat";
  workingMemory: WorkingMemory;
  maxContextChars: number;
  promptsDir?: string;
  onCompiled?: (pkg: ContextPackage, snapshotId: number) => void;
}

function hydrateWorkingMemoryFromBranch(
  entries: ReadonlyArray<{ type: string; customType?: string; data?: unknown }>,
  workingMemory: WorkingMemory,
): void {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.type === "custom" && entry.customType === "research_working_state" && entry.data) {
      workingMemory.hydrateFromSnapshot(entry.data as Partial<WorkingMemoryState>);
      return;
    }
  }
}

/**
 * Official Pi extension connecting our standalone ContextCompiler and MemorySystem
 * into Pi's session_start, session_tree, before_agent_start, and context lifecycle hooks.
 */
export function createContextMemoryExtension(options: ContextMemoryExtensionOptions): InlineExtension {
  const {
    compiler,
    company,
    asOfDate,
    runId,
    mode,
    workingMemory,
    maxContextChars,
    promptsDir,
    onCompiled,
  } = options;

  let lastCompiledPkg: ContextPackage | null = null;

  return {
    name: "context-memory",
    factory(pi: ExtensionAPI): void {
      pi.on("session_start", (_event, ctx) => {
        hydrateWorkingMemoryFromBranch(ctx.sessionManager.getBranch() as any, workingMemory);
      });

      pi.on("session_tree", (_event, ctx) => {
        hydrateWorkingMemoryFromBranch(ctx.sessionManager.getBranch() as any, workingMemory);
      });

      pi.on("before_agent_start", async () => {
        const pkg = await compiler.compile({
          runId,
          company,
          asOfDate,
          budgetChars: maxContextChars,
          evidenceLimit: mode === "report" ? 14 : 10,
          promptsDir,
        });
        const snapshotId = await compiler.persistSnapshot(pkg, null);
        lastCompiledPkg = pkg;
        onCompiled?.(pkg, snapshotId);

        const sections = [
          pkg.systemSection,
          mode === "report" ? pkg.structureSection : "",
          pkg.memorySection,
          pkg.financialSection,
          pkg.evidenceSection,
        ].filter((s) => s.trim().length > 0);

        return {
          systemPrompt: sections.join("\n\n---\n\n"),
        };
      });

      pi.on("context", (event) => {
        const systemOverhead = lastCompiledPkg ? lastCompiledPkg.metrics.totalChars : 0;
        const messageBudget = Math.max(12_000, maxContextChars - Math.min(systemOverhead, Math.floor(maxContextChars * 0.55)));
        const pruned = pruneMessagesPreservingToolPairs(event.messages, {
          maxContextChars: messageBudget,
          perToolResultCap: 6_000,
        });
        return { messages: pruned };
      });
    },
  };
}
