import type { DbQueryable } from "../data-engine/storage/pool.js";
import {
  extractStructuredEpisodicSummary,
  loadEpisodicMemory,
  saveEpisodicSnapshot,
  type EpisodicMemoryRow,
} from "./episodic.js";
import { loadSemanticMemory, saveSemanticRule, type SemanticMemoryRow } from "./semantic.js";
import { WorkingMemory, type WorkingMemoryState } from "./working.js";

export {
  extractStructuredEpisodicSummary,
  loadEpisodicMemory,
  loadSemanticMemory,
  saveEpisodicSnapshot,
  saveSemanticRule,
  WorkingMemory,
  type EpisodicMemoryRow,
  type SemanticMemoryRow,
  type WorkingMemoryState,
};

export interface LoadedMemoryBundle {
  episodic: EpisodicMemoryRow[];
  semantic: SemanticMemoryRow[];
  credibilityOverrides: Map<string, 1 | 2 | 3 | 4>;
  filterRules: Record<string, unknown>;
}

export class MemoryService {
  constructor(private readonly db: DbQueryable) {}

  async loadIsolated(companyId: number, asOfDate: Date): Promise<LoadedMemoryBundle> {
    const [episodic, semantic] = await Promise.all([
      loadEpisodicMemory(this.db, { companyId, asOfDate, limit: 5 }),
      loadSemanticMemory(this.db, { companyId, asOfDate }),
    ]);

    const credibilityOverrides = new Map<string, 1 | 2 | 3 | 4>();
    const filterRules: Record<string, unknown> = {};

    for (const row of semantic) {
      if (row.scope === "credibility_override" && row.memoryValue && typeof row.memoryValue === "object") {
        const rec = row.memoryValue as { sourceName?: string; tier?: number };
        if (rec.sourceName && rec.tier && rec.tier >= 1 && rec.tier <= 4) {
          credibilityOverrides.set(rec.sourceName, rec.tier as 1 | 2 | 3 | 4);
        }
      } else if (row.scope === "filter_rules" && row.memoryValue && typeof row.memoryValue === "object") {
        filterRules[row.memoryKey] = row.memoryValue;
      }
    }

    return { episodic, semantic, credibilityOverrides, filterRules };
  }

  renderMemoryCard(bundle: LoadedMemoryBundle): string {
    const parts: string[] = [];
    if (bundle.episodic.length > 0) {
      parts.push(
        "### 情景记忆 (Episodic Memory)\n" +
          bundle.episodic
            .map(
              (ep, i) =>
                `- [#${i + 1} ${ep.asOfDate.slice(0, 10)}] ${ep.thesisSummary}${ep.keyHypotheses.length > 0 ? `；历史假设：${ep.keyHypotheses.join("；")}` : ""}`,
            )
            .join("\n"),
      );
    } else {
      parts.push("### 情景记忆 (Episodic Memory)\n- 本期为当前截止日前的首次覆盖记录。");
    }

    if (bundle.semantic.length > 0) {
      parts.push(
        "### 语义与规则记忆 (Semantic Memory)\n" +
          bundle.semantic
            .slice(0, 12)
            .map((sm) => `- [${sm.scope}/${sm.memoryKey} @ ${sm.validFrom.slice(0, 10)}] ${JSON.stringify(sm.memoryValue)}`)
            .join("\n"),
      );
    }

    return parts.join("\n\n");
  }

  async recordEpisodicFromReport(params: {
    companyId: number;
    reportId: number;
    asOfDate: Date;
    markdown: string;
    watchedSignals?: string[];
  }): Promise<number> {
    const { thesisSummary, keyHypotheses } = extractStructuredEpisodicSummary(params.markdown);
    return saveEpisodicSnapshot(this.db, {
      companyId: params.companyId,
      reportId: params.reportId,
      asOfDate: params.asOfDate,
      thesisSummary,
      keyHypotheses,
      watchedSignals: params.watchedSignals ?? [],
    });
  }
}
