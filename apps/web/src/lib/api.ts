export interface CompanySummary {
  id: number;
  ticker: string;
  name: string;
  isPublic: boolean;
  sectorTags: string[];
  evidenceCount: number;
  metricCount: number;
  signalCount: number;
  reportCount: number;
}

export interface OverviewResponse {
  counts: {
    companies: number;
    sources: number;
    raw_items: number;
    evidence_chunks: number;
    financial_metrics: number;
    people_timeline: number;
    signals: number;
    reports: number;
    tool_traces: number;
    context_snapshots: number;
    episodic_memory: number;
    semantic_memory: number;
  };
  sources: Array<{
    id: number;
    name: string;
    sourceType: string;
    credibilityTier: 1 | 2 | 3 | 4;
    roleLabel: string;
    enabled: boolean;
    itemCount: number;
  }>;
  ingestRuns: Array<{
    id: number;
    mode: string;
    status: string;
    startedAt: string;
    finishedAt: string | null;
    itemsFetched: number;
    itemsInserted: number;
    itemsDeduped: number;
    chunksCreated: number;
    errorSummary: string | null;
  }>;
}

export interface FinancialTrendItem {
  metricId: number;
  metricName: string;
  periodType: string;
  fiscalPeriod: string;
  periodEnd: string;
  disclosedAt: string;
  value: number;
  unit: string;
  qoqPct: number | null;
  yoyPct: number | null;
}

export interface EvidenceItem {
  chunkId: number;
  rawItemId: number;
  sourceName: string;
  sourceType: string;
  credibilityTier: 1 | 2 | 3 | 4;
  title: string;
  publishedAt: string;
  url: string;
  locationRef: string;
  quoteText: string;
  topicTags: string[];
}

export interface SignalItem {
  id: number;
  signalKey: string;
  signalType: string;
  asOfDate: string;
  independentSourceCount: number;
  sourceTypes: string[];
  bestCredibilityTier: 1 | 2 | 3 | 4;
  confidence: number;
  status: string;
  whatHappened: string;
  whyFollowUp: string;
  counterEvidence: string;
}

export interface ReportItem {
  id: number;
  asOfDate: string;
  modelId: string;
  promptVersion: string;
  title: string;
  markdownContent: string;
  reportPath: string | null;
  verificationStatus: string;
  createdAt: string;
  verification: {
    totalClaims: number;
    citedClaims: number;
    citationCoverage: number;
    totalQuotes: number;
    verifiedQuotes: number;
    quotePassRate: number;
    totalNumbers: number;
    verifiedNumbers: number;
    numericPassRate: number;
    tierViolations: number;
    blockedSamples: Array<{
      category: string;
      lineNumber: number;
      excerpt: string;
      reason: string;
    }>;
  } | null;
}

export interface ToolTraceItem {
  id: number;
  runId: string;
  reportId: number | null;
  toolName: string;
  inputArgs: Record<string, unknown>;
  effectiveArgs: Record<string, unknown> | null;
  outputChars: number;
  latencyMs: number;
  isError: boolean;
  blockedReason: string | null;
  createdAt: string;
}

export interface CompanyBundleResponse {
  company: {
    id: number;
    ticker: string;
    name: string;
    isPublic: boolean;
    sectorTags: string[];
  };
  asOfDate: string;
  financials: {
    dataGap: boolean;
    dataGapReason: string | null;
    metrics: FinancialTrendItem[];
  };
  evidence: EvidenceItem[];
  people: Array<{
    id: number;
    personName: string;
    role: string | null;
    changeType: string;
    eventDate: string | null;
    disclosedAt: string;
    evidenceTier: 1 | 2 | 3 | 4;
    summary: string;
    sourceUrl: string | null;
  }>;
  signals: SignalItem[];
  reports: ReportItem[];
  toolTraces: ToolTraceItem[];
}

export interface ContextLayerItem {
  key: string;
  label: string;
  chars: number;
}

export interface ContextChunkSummary {
  chunkId: number;
  sourceName: string;
  sourceType: string;
  credibilityTier: 1 | 2 | 3 | 4;
  publishedAt: string;
  contextScore: number;
  locationRef: string;
  preview: string;
}

export interface ContextResponse {
  company: { id: number; ticker: string; name: string };
  asOfDate: string;
  persistedSnapshot: {
    id: number;
    runId: string;
    reportId: number | null;
    asOfDate: string;
    promptVersion: string;
    budgetChars: number;
    totalChars: number;
    systemChars: number;
    memoryChars: number;
    financialChars: number;
    evidenceChars: number;
    retainedChunks: ContextChunkSummary[];
    prunedCount: number;
    createdAt: string;
  } | null;
  livePreview: {
    promptVersion: string;
    metrics: {
      budgetChars: number;
      totalChars: number;
      systemChars: number;
      memoryChars: number;
      financialChars: number;
      evidenceChars: number;
      prunedCount: number;
    };
    layers: ContextLayerItem[];
    retainedChunks: ContextChunkSummary[];
  };
}

export interface MemoryResponse {
  company: { id: number; ticker: string; name: string };
  asOfDate: string;
  workingSessions: Array<{
    sessionId: string;
    entryCount: number;
    latestWorkingState: {
      runId?: string;
      collectedChunkIds?: number[];
      toolCallCount?: number;
      outline?: string[];
      openConflicts?: string[];
    } | null;
    branchNodes: Array<{
      id: string;
      parentId: string | null;
      type: string;
      customType?: string;
      timestamp?: string;
    }>;
  }>;
  episodic: Array<{
    id: number;
    reportId: number | null;
    asOfDate: string;
    memoryType: string;
    thesisSummary: string;
    keyHypotheses: string[];
    watchedSignals: string[];
  }>;
  semantic: Array<{
    id: number;
    scope: string;
    memoryKey: string;
    memoryValue: unknown;
    confidence: number;
    sourceNote: string | null;
    validFrom: string;
    validTo: string | null;
  }>;
}

export interface IngestActionResponse {
  runId?: number;
  status: string;
  itemsFetched?: number;
  itemsInserted?: number;
  itemsDeduped?: number;
  chunksCreated?: number;
  errorSummary?: string | null;
}

export interface SignalsActionResponse {
  ticker: string;
  asOfDate: string;
  signals: SignalItem[];
}

export interface ReportActionResponse {
  runId: string;
  reportId: number | null;
  snapshotId: number | null;
  ticker: string;
  asOfDate: string;
  verification?: {
    status?: string;
    citationCoverage?: number;
    quotePassRate?: number;
    numericPassRate?: number;
  } | null;
  markdown: string;
}

interface FetchOptions {
  signal?: AbortSignal;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(body || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export const api = {
  health: (opts?: FetchOptions) =>
    fetchJson<{ ok: boolean; llmModel: string; llmConfigured: boolean }>("/api/health", {
      signal: opts?.signal,
    }),
  overview: (opts?: FetchOptions) => fetchJson<OverviewResponse>("/api/overview", { signal: opts?.signal }),
  companies: (opts?: FetchOptions) =>
    fetchJson<{ companies: CompanySummary[] }>("/api/companies", { signal: opts?.signal }),
  company: (ticker: string, asOf: string, opts?: FetchOptions) =>
    fetchJson<CompanyBundleResponse>(
      `/api/company/${encodeURIComponent(ticker)}?as_of=${encodeURIComponent(asOf)}`,
      { signal: opts?.signal },
    ),
  context: (ticker: string, asOf: string, opts?: FetchOptions) =>
    fetchJson<ContextResponse>(
      `/api/context/${encodeURIComponent(ticker)}?as_of=${encodeURIComponent(asOf)}`,
      { signal: opts?.signal },
    ),
  memory: (ticker: string, asOf: string, opts?: FetchOptions) =>
    fetchJson<MemoryResponse>(
      `/api/memory/${encodeURIComponent(ticker)}?as_of=${encodeURIComponent(asOf)}`,
      { signal: opts?.signal },
    ),
  runIngest: (tickers?: string[]) =>
    fetchJson<IngestActionResponse>("/api/actions/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tickers }),
    }),
  runSignals: (ticker: string, asOf: string) =>
    fetchJson<SignalsActionResponse>("/api/actions/signals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticker, as_of: asOf }),
    }),
  runReport: (ticker: string, asOf: string) =>
    fetchJson<ReportActionResponse>("/api/actions/report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticker, as_of: asOf }),
    }),
};

export interface ChatSseHandlers {
  onDelta: (text: string) => void;
  onToolStart: (toolName: string, args: unknown) => void;
  onToolEnd: (toolName: string, isError: boolean, durationMs: number) => void;
  onGuardrailBlock: (toolName: string, reason: string) => void;
  onContextCompiled: (snapshotId: number, totalChars: number, budgetChars: number) => void;
  onComplete: (payload: { sessionId: string; markdown: string; snapshotId: number | null }) => void;
  onError: (message: string) => void;
}

export async function streamChat(
  params: { ticker: string; asOf: string; prompt: string; sessionId?: string; signal?: AbortSignal },
  handlers: ChatSseHandlers,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: params.signal,
      body: JSON.stringify({
        ticker: params.ticker,
        as_of: params.asOf,
        prompt: params.prompt,
        sessionId: params.sessionId,
      }),
    });
  } catch (err) {
    if (params.signal?.aborted) return;
    handlers.onError(err instanceof Error ? err.message : "网络连接失败");
    return;
  }

  if (!res.ok || !res.body) {
    if (params.signal?.aborted) return;
    handlers.onError(`Chat stream failed (${res.status})`);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let terminalSeen = false;

  const dispatchFrame = (frame: string) => {
    let eventName = "message";
    let dataLine = "";
    for (const rawLine of frame.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
    }
    if (!dataLine) return;

    let parsed: Record<string, any>;
    try {
      parsed = JSON.parse(dataLine) as Record<string, any>;
    } catch {
      return;
    }

    if (eventName === "delta") {
      handlers.onDelta(String(parsed.text ?? ""));
    } else if (eventName === "tool_start") {
      handlers.onToolStart(String(parsed.toolName ?? ""), parsed.args);
    } else if (eventName === "tool_end") {
      handlers.onToolEnd(String(parsed.toolName ?? ""), Boolean(parsed.isError), Number(parsed.durationMs ?? 0));
    } else if (eventName === "guardrail_block") {
      handlers.onGuardrailBlock(String(parsed.toolName ?? ""), String(parsed.reason ?? ""));
    } else if (eventName === "context_compiled") {
      handlers.onContextCompiled(
        Number(parsed.snapshotId ?? 0),
        Number(parsed.metrics?.totalChars ?? 0),
        Number(parsed.metrics?.budgetChars ?? 80000),
      );
    } else if (eventName === "complete") {
      terminalSeen = true;
      handlers.onComplete({
        sessionId: String(parsed.sessionId ?? ""),
        markdown: String(parsed.markdown ?? ""),
        snapshotId: parsed.snapshotId ? Number(parsed.snapshotId) : null,
      });
    } else if (eventName === "error") {
      terminalSeen = true;
      handlers.onError(String(parsed.message ?? "Unknown error"));
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        if (frame.trim()) dispatchFrame(frame);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) dispatchFrame(buffer);

    if (!terminalSeen && !params.signal?.aborted) {
      handlers.onError("流式连接在收到完成事件前中断");
    }
  } catch (err) {
    if (!params.signal?.aborted && !terminalSeen) {
      handlers.onError(err instanceof Error ? err.message : "流式读取异常中断");
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore cancel error on closed stream
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore release error
    }
  }
}
