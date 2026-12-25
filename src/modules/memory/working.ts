import type { FinancialQueryResult } from "../data-engine/storage/queries.js";

export interface WorkingMemoryState {
  runId: string;
  companyTicker: string;
  asOfDate: string;
  outline: string[];
  collectedChunkIds: number[];
  financialSnapshot: FinancialQueryResult | null;
  valuationOutputs: unknown[];
  openConflicts: string[];
  toolCallCount: number;
  branchId?: string;
}

export class WorkingMemory {
  readonly runId: string;
  readonly companyTicker: string;
  readonly asOfDate: string;
  outline: string[];
  readonly collectedChunkIds = new Set<number>();
  financialSnapshot: FinancialQueryResult | null = null;
  readonly valuationOutputs: unknown[] = [];
  readonly openConflicts: string[] = [];
  toolCallCount = 0;

  constructor(runId: string, companyTicker: string, asOfDate: Date, outline?: string[]) {
    this.runId = runId;
    this.companyTicker = companyTicker;
    this.asOfDate = asOfDate.toISOString();
    this.outline = outline ?? [
      "1. 核心投资判断与摘要",
      "2. 基本面与财务趋势",
      "3. 业务进展、竞争格局与关键信号",
      "4. 领导层治理、人才流动与组织文化",
      "5. 估值情景分析",
      "6. 风险、观点冲突与证伪条件",
    ];
  }

  recordChunkIds(ids: number[]): void {
    for (const id of ids) {
      if (Number.isInteger(id) && id > 0) this.collectedChunkIds.add(id);
    }
  }

  recordFinancials(res: FinancialQueryResult): void {
    this.financialSnapshot = res;
  }

  recordValuation(res: unknown): void {
    this.valuationOutputs.push(res);
  }

  addConflict(note: string): void {
    if (note.trim() && !this.openConflicts.includes(note.trim())) {
      this.openConflicts.push(note.trim());
    }
  }

  hydrateFromSnapshot(state: Partial<WorkingMemoryState>): void {
    if (Array.isArray(state.outline) && state.outline.length > 0) this.outline = [...state.outline];
    if (Array.isArray(state.collectedChunkIds)) {
      this.collectedChunkIds.clear();
      this.recordChunkIds(state.collectedChunkIds);
    }
    if (state.financialSnapshot !== undefined) this.financialSnapshot = state.financialSnapshot;
    if (Array.isArray(state.valuationOutputs)) {
      this.valuationOutputs.length = 0;
      this.valuationOutputs.push(...state.valuationOutputs);
    }
    if (Array.isArray(state.openConflicts)) {
      this.openConflicts.length = 0;
      this.openConflicts.push(...state.openConflicts);
    }
    if (typeof state.toolCallCount === "number") this.toolCallCount = state.toolCallCount;
  }

  snapshot(branchId?: string): WorkingMemoryState {
    return {
      runId: this.runId,
      companyTicker: this.companyTicker,
      asOfDate: this.asOfDate,
      outline: [...this.outline],
      collectedChunkIds: Array.from(this.collectedChunkIds).sort((a, b) => a - b),
      financialSnapshot: this.financialSnapshot,
      valuationOutputs: [...this.valuationOutputs],
      openConflicts: [...this.openConflicts],
      toolCallCount: this.toolCallCount,
      ...(branchId ? { branchId } : {}),
    };
  }
}
