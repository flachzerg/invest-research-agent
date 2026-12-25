import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Brain,
  CheckCircle2,
  Database,
  Layers,
  Lock,
  RefreshCw,
  X,
  XCircle,
} from "lucide-react";
import { BauhausDatePicker, getLocalIsoDate } from "@/components/bauhaus/date-picker";
import { IconHint } from "@/components/bauhaus/primitives";
import { AgentView } from "@/components/views/AgentView";
import { ContextView } from "@/components/views/ContextView";
import { DataEngineView } from "@/components/views/DataEngineView";
import { MemoryView } from "@/components/views/MemoryView";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  api,
  type CompanyBundleResponse,
  type CompanySummary,
  type ContextResponse,
  type MemoryResponse,
  type OverviewResponse,
} from "@/lib/api";

export type ViewId = "data" | "context" | "memory" | "agent";

interface ActionNotice {
  tone: "ok" | "warn" | "error";
  message: string;
}

const NAV_ITEMS: Array<{
  id: ViewId;
  step: string;
  label: string;
  icon: typeof Bot;
}> = [
  { id: "data", step: "01", label: "数据引擎", icon: Database },
  { id: "context", step: "02", label: "上下文组装", icon: Layers },
  { id: "memory", step: "03", label: "记忆系统", icon: Brain },
  { id: "agent", step: "04", label: "投研对话", icon: Bot },
];

export function App() {
  const [view, setView] = useState<ViewId>("data");
  const [ticker, setTicker] = useState("NVDA");
  const [asOf, setAsOf] = useState(() => getLocalIsoDate());
  const [healthy, setHealthy] = useState<boolean | null>(null);
  const [companies, setCompanies] = useState<CompanySummary[]>([]);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [bundle, setBundle] = useState<CompanyBundleResponse | null>(null);
  const [contextData, setContextData] = useState<ContextResponse | null>(null);
  const [memoryData, setMemoryData] = useState<MemoryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<ActionNotice | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const prevSelectionRef = useRef<string>(`${ticker}::${asOf}`);

  const triggerReload = useCallback(async () => {
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    const selectionKey = `${ticker}::${asOf}`;
    if (prevSelectionRef.current !== selectionKey) {
      prevSelectionRef.current = selectionKey;
      setBundle(null);
      setContextData(null);
      setMemoryData(null);
    }

    setLoading(true);
    setLoadError(null);

    void (async () => {
      try {
        const results = await Promise.allSettled([
          api.health({ signal: controller.signal }),
          api.companies({ signal: controller.signal }),
          api.overview({ signal: controller.signal }),
          api.company(ticker, asOf, { signal: controller.signal }),
          api.context(ticker, asOf, { signal: controller.signal }),
          api.memory(ticker, asOf, { signal: controller.signal }),
        ]);

        if (controller.signal.aborted || seq !== requestSeqRef.current) return;

        const [healthRes, compRes, ovRes, bundleRes, ctxRes, memRes] = results;

        if (healthRes.status === "fulfilled") {
          setHealthy(healthRes.value.ok);
        } else {
          setHealthy(false);
        }

        const errors: string[] = [];

        if (compRes.status === "fulfilled") setCompanies(compRes.value.companies);
        else errors.push("公司列表");

        if (ovRes.status === "fulfilled") setOverview(ovRes.value);
        else errors.push("全局概览");

        if (bundleRes.status === "fulfilled") setBundle(bundleRes.value);
        else errors.push(`${ticker} 公司数据`);

        if (ctxRes.status === "fulfilled") setContextData(ctxRes.value);
        else errors.push("上下文编译");

        if (memRes.status === "fulfilled") setMemoryData(memRes.value);
        else errors.push("记忆视图");

        if (errors.length > 0) {
          setLoadError(`加载失败：${errors.join("、")}`);
        }
      } finally {
        if (!controller.signal.aborted && seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [ticker, asOf, reloadTick]);

  async function runAction(kind: "ingest" | "signals" | "report") {
    const targetTicker = ticker;
    const targetAsOf = asOf;
    setBusyAction(kind);
    setActionNotice(null);
    try {
      if (kind === "ingest") {
        const res = await api.runIngest([targetTicker]);
        if (res.status === "failed") {
          setActionNotice({
            tone: "error",
            message: `${targetTicker} 采集失败：${res.errorSummary ?? "信源不可用"}`,
          });
        } else if (res.status === "partial_success") {
          setActionNotice({
            tone: "warn",
            message: `${targetTicker} 部分采集成功（新增 ${res.itemsInserted ?? 0} 条，${res.errorSummary ?? "部分信源跳过"}）`,
          });
        } else {
          setActionNotice({
            tone: "ok",
            message: `${targetTicker} 采集完成（新增 ${res.itemsInserted ?? 0} 条，切片 ${res.chunksCreated ?? 0} 条）`,
          });
        }
      } else if (kind === "signals") {
        const res = await api.runSignals(targetTicker, targetAsOf);
        setActionNotice({
          tone: "ok",
          message: `${targetTicker} 信号检测完成（命中 ${res.signals.length} 条活跃信号）`,
        });
      } else if (kind === "report") {
        const res = await api.runReport(targetTicker, targetAsOf);
        setActionNotice({
          tone: "ok",
          message: `${targetTicker} 核验研报生成完成（编号 #${res.reportId ?? 0}）`,
        });
      }
      setReloadTick((t) => t + 1);
    } catch (err) {
      setActionNotice({
        tone: "error",
        message: err instanceof Error ? err.message : "操作执行失败",
      });
    } finally {
      setBusyAction(null);
    }
  }

  const activeNav = NAV_ITEMS.find((n) => n.id === view) ?? NAV_ITEMS[0]!;
  const currentCompanySummary = companies.find((c) => c.ticker === ticker) ?? null;

  return (
    <TooltipProvider delayDuration={150}>
      <div className="min-h-screen flex bg-[#F5F3EE] text-[#141413]">
        {/* Left Bauhaus Geometric Rail — Single Primary Navigation */}
        <aside className="w-[74px] shrink-0 border-r-[1.5px] border-[#141413] bg-white flex flex-col items-center py-4 gap-5">
          <IconHint label="美股基本面投研工作台">
            <div className="grid grid-cols-2 gap-1 p-1 border-[1.5px] border-[#141413] bg-[#F5F3EE]">
              <div className="h-3.5 w-3.5 bg-[#1D4ED8]" />
              <div className="h-3.5 w-3.5 rounded-full bg-[#D63B25]" />
              <div className="h-3.5 w-3.5 bg-[#EAB308]" />
              <div className="h-3.5 w-3.5 bg-[#141413]" />
            </div>
          </IconHint>

          <nav aria-label="主功能导航" className="flex flex-col items-center gap-3.5 flex-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <IconHint key={item.id} label={`${item.step} ${item.label}`}>
                  <Button
                    variant={active ? "cobalt" : "outline"}
                    size="icon"
                    aria-label={`${item.step} ${item.label}`}
                    aria-current={active ? "page" : undefined}
                    className="h-11 w-11 relative"
                    onClick={() => setView(item.id)}
                  >
                    <Icon className="h-5 w-5" />
                    <span className="absolute -bottom-1 -right-1 text-[9px] font-black px-1 bg-white text-[#141413] border border-[#141413] tabular-nums">
                      {item.step}
                    </span>
                  </Button>
                </IconHint>
              );
            })}
          </nav>

          <IconHint label={healthy ? "PostgreSQL 与 Pi 运行时在线" : "服务离线"}>
            <Badge variant={healthy ? "cobalt" : "vermilion"} className="p-1.5">
              {healthy ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
            </Badge>
          </IconHint>
        </aside>

        {/* Main Architectural Shell */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Top Architectural Control Bar: Active Stage + 1-Click Ticker Strip + Date Picker */}
          <header className="h-14 border-b-[1.5px] border-[#141413] bg-white px-5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <Badge variant="default" className="px-2 py-1 text-xs font-black tabular-nums">
                {activeNav.step}
              </Badge>
              <h1 className="text-sm font-black tracking-tight shrink-0">{activeNav.label}</h1>

              {/* 1-Click Bauhaus Company Ticker Strip */}
              <div className="hidden lg:flex items-center gap-1.5 pl-3 border-l-[1.5px] border-[#141413]/25">
                {(companies.length > 0
                  ? companies
                  : [
                      { id: 1, ticker: "NVDA", name: "NVIDIA", isPublic: true, sectorTags: [], evidenceCount: 0, metricCount: 0, signalCount: 0, reportCount: 0 },
                      { id: 2, ticker: "MSFT", name: "Microsoft", isPublic: true, sectorTags: [], evidenceCount: 0, metricCount: 0, signalCount: 0, reportCount: 0 },
                      { id: 3, ticker: "META", name: "Meta", isPublic: true, sectorTags: [], evidenceCount: 0, metricCount: 0, signalCount: 0, reportCount: 0 },
                      { id: 4, ticker: "GOOGL", name: "Alphabet", isPublic: true, sectorTags: [], evidenceCount: 0, metricCount: 0, signalCount: 0, reportCount: 0 },
                      { id: 5, ticker: "TSM", name: "TSMC", isPublic: true, sectorTags: [], evidenceCount: 0, metricCount: 0, signalCount: 0, reportCount: 0 },
                      { id: 6, ticker: "OPENAI", name: "OpenAI", isPublic: false, sectorTags: [], evidenceCount: 0, metricCount: 0, signalCount: 0, reportCount: 0 },
                    ]
                ).map((c) => {
                  const selected = c.ticker === ticker;
                  return (
                    <IconHint
                      key={c.ticker}
                      label={`${c.name}（${c.evidenceCount} 切片，${c.signalCount} 信号）`}
                    >
                      <Button
                        variant={selected ? "cobalt" : "outline"}
                        size="sm"
                        aria-label={`切换到 ${c.ticker}`}
                        className="h-8 px-2.5 gap-1.5"
                        onClick={() => setTicker(c.ticker)}
                      >
                        {!c.isPublic && <Lock className="h-3 w-3 text-[#EAB308]" />}
                        <span className="font-black text-xs">{c.ticker}</span>
                        {c.signalCount > 0 && (
                          <span
                            className={`h-2 w-2 rounded-full ${selected ? "bg-[#EAB308]" : "bg-[#D63B25]"}`}
                          />
                        )}
                      </Button>
                    </IconHint>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <BauhausDatePicker value={asOf} onChange={setAsOf} />
              <IconHint label="刷新工作台数据">
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="刷新工作台数据"
                  disabled={loading}
                  onClick={() => void triggerReload()}
                >
                  <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
                </Button>
              </IconHint>
            </div>
          </header>

          {/* Active Stage */}
          <main className="flex-1 p-5 bauhaus-grid-bg overflow-y-auto">
            <div className="max-w-[1440px] mx-auto flex flex-col gap-4">
              {(loadError || actionNotice) && (
                <div className="flex flex-col gap-2">
                  {loadError && (
                    <div
                      role="alert"
                      className="bauhaus-frame bg-white px-3.5 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Badge variant="vermilion" className="px-1.5">
                          <AlertTriangle className="h-3.5 w-3.5" />
                        </Badge>
                        <span className="text-xs font-bold truncate">{loadError}</span>
                      </div>
                      <Button variant="outline" size="sm" disabled={loading} onClick={() => void triggerReload()}>
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>重试</span>
                      </Button>
                    </div>
                  )}
                  {actionNotice && (
                    <div
                      role="status"
                      className="bauhaus-frame bg-white px-3.5 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Badge
                          variant={
                            actionNotice.tone === "error"
                              ? "vermilion"
                              : actionNotice.tone === "warn"
                                ? "ochre"
                                : "cobalt"
                          }
                          className="px-1.5"
                        >
                          {actionNotice.tone === "ok" ? (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          ) : (
                            <AlertTriangle className="h-3.5 w-3.5" />
                          )}
                        </Badge>
                        <span className="text-xs font-bold truncate">{actionNotice.message}</span>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="关闭操作提示"
                        onClick={() => setActionNotice(null)}
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
              )}
              {view === "data" && (
                <DataEngineView
                  ticker={ticker}
                  companySummary={currentCompanySummary}
                  overview={overview}
                  bundle={bundle}
                  busyAction={busyAction}
                  onRunIngest={() => runAction("ingest")}
                  onRunSignals={() => runAction("signals")}
                />
              )}
              {view === "context" && <ContextView data={contextData} />}
              {view === "memory" && <MemoryView data={memoryData} onJumpToAgent={() => setView("agent")} />}
              {view === "agent" && (
                <AgentView
                  ticker={ticker}
                  asOf={asOf}
                  bundle={bundle}
                  busyAction={busyAction}
                  onGenerateReport={() => runAction("report")}
                  onRefresh={triggerReload}
                />
              )}
            </div>
          </main>
        </div>
      </div>
    </TooltipProvider>
  );
}
