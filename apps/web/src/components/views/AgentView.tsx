import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  FileText,
  Hash,
  Play,
  Quote,
  Send,
  ShieldAlert,
  ShieldCheck,
  User,
  Wrench,
  XCircle,
} from "lucide-react";
import { CitedMarkdown, EmptyState, IconHint, MetricTile, StatusIcon } from "@/components/bauhaus/primitives";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { streamChat, type CompanyBundleResponse } from "@/lib/api";

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  tools: Array<{ name: string; status: "running" | "done" | "error" | "blocked"; durationMs?: number; reason?: string }>;
}

const QUICK_PROMPTS = [
  { icon: FileText, label: "财报趋势", text: "基于已披露财报与多源证据，总结最新季度营收趋势与核心变化，附引用。" },
  { icon: ShieldAlert, label: "风险信号", text: "梳理当前活跃信号、管理层或人才变动以及潜在证伪条件，附证据引用。" },
  { icon: Quote, label: "估值情景", text: "调用估值工具计算乐观、基准、悲观情景，并说明关键假设依据。" },
];

export function AgentView({
  ticker,
  asOf,
  bundle,
  busyAction,
  onGenerateReport,
  onRefresh,
}: {
  ticker: string;
  asOf: string;
  bundle: CompanyBundleResponse | null;
  busyAction: string | null;
  onGenerateReport: () => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [draft, setDraft] = useState("");
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [streaming, setStreaming] = useState(false);

  const streamAbortRef = useRef<AbortController | null>(null);
  const streamSeqRef = useRef(0);

  // Isolate chat turns and Pi session per (ticker, asOf) and cancel any in-flight stream on switch/unmount
  useEffect(() => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    streamSeqRef.current += 1;
    setTurns([]);
    setSessionId(undefined);
    setStreaming(false);
    return () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      streamSeqRef.current += 1;
    };
  }, [ticker, asOf]);

  const latestReport = bundle?.reports[0] ?? null;
  const ver = latestReport?.verification ?? null;

  async function handleSend(promptText?: string) {
    const text = (promptText ?? draft).trim();
    if (!text || streaming) return;
    setDraft("");
    setStreaming(true);

    streamAbortRef.current?.abort();
    const controller = new AbortController();
    streamAbortRef.current = controller;
    const streamSeq = ++streamSeqRef.current;

    const userId = `u-${Date.now()}`;
    const assistantId = `a-${Date.now()}`;
    setTurns((prev) => [
      ...prev,
      { id: userId, role: "user", content: text, tools: [] },
      { id: assistantId, role: "assistant", content: "", tools: [] },
    ]);

    try {
      await streamChat(
        { ticker, asOf, prompt: text, sessionId, signal: controller.signal },
        {
          onDelta: (delta) => {
            if (streamSeq !== streamSeqRef.current) return;
            setTurns((prev) =>
              prev.map((t) => (t.id === assistantId ? { ...t, content: t.content + delta } : t)),
            );
          },
          onToolStart: (toolName) => {
            if (streamSeq !== streamSeqRef.current) return;
            setTurns((prev) =>
              prev.map((t) =>
                t.id === assistantId ? { ...t, tools: [...t.tools, { name: toolName, status: "running" }] } : t,
              ),
            );
          },
          onToolEnd: (toolName, isError, durationMs) => {
            if (streamSeq !== streamSeqRef.current) return;
            setTurns((prev) =>
              prev.map((t) => {
                if (t.id !== assistantId) return t;
                const nextTools = [...t.tools];
                for (let i = nextTools.length - 1; i >= 0; i--) {
                  if (nextTools[i]?.name === toolName && nextTools[i]?.status === "running") {
                    nextTools[i] = { name: toolName, status: isError ? "error" : "done", durationMs };
                    break;
                  }
                }
                return { ...t, tools: nextTools };
              }),
            );
          },
          onGuardrailBlock: (toolName, reason) => {
            if (streamSeq !== streamSeqRef.current) return;
            setTurns((prev) =>
              prev.map((t) =>
                t.id === assistantId
                  ? { ...t, tools: [...t.tools, { name: toolName, status: "blocked", reason }] }
                  : t,
              ),
            );
          },
          onContextCompiled: () => {},
          onComplete: (payload) => {
            if (streamSeq !== streamSeqRef.current) return;
            if (payload.sessionId) setSessionId(payload.sessionId);
            const finalMarkdown = payload.markdown.trim();
            setTurns((prev) =>
              prev.map((t) =>
                t.id === assistantId && finalMarkdown ? { ...t, content: finalMarkdown } : t,
              ),
            );
            void onRefresh();
          },
          onError: (msg) => {
            if (streamSeq !== streamSeqRef.current) return;
            setTurns((prev) =>
              prev.map((t) => (t.id === assistantId ? { ...t, content: `Error: ${msg}` } : t)),
            );
          },
        },
      );
    } catch (err) {
      if (streamSeq === streamSeqRef.current && !controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : String(err);
        setTurns((prev) =>
          prev.map((t) => (t.id === assistantId ? { ...t, content: `Error: ${msg}` } : t)),
        );
      }
    } finally {
      if (streamSeq === streamSeqRef.current) {
        setStreaming(false);
        if (streamAbortRef.current === controller) {
          streamAbortRef.current = null;
        }
      }
    }
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 min-h-[calc(100vh-100px)]">
      {/* Primary Interactive Conversation Canvas */}
      <Card className="xl:col-span-7 flex flex-col">
        <CardHeader>
          <CardTitle>
            <Bot className="h-4 w-4 text-[#1D4ED8]" />
            <span>投研对话</span>
            <Badge variant="cobalt">{ticker}</Badge>
          </CardTitle>
          <IconHint label="生成并核验完整投研报告">
            <Button
              variant="cobalt"
              size="sm"
              disabled={busyAction !== null || streaming}
              onClick={() => void onGenerateReport()}
            >
              <Play className="h-3.5 w-3.5" />
              <span>{busyAction === "report" ? "生成中" : "生成报告"}</span>
            </Button>
          </IconHint>
        </CardHeader>

        <CardContent className="flex-1 flex flex-col gap-3 p-4">
          <ScrollArea className="flex-1 min-h-[460px] pr-3">
            {turns.length === 0 ? (
              <EmptyState
                icon={Bot}
                title={`向 ${ticker} 投研 Agent 提问`}
                action={
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {QUICK_PROMPTS.map((qp) => {
                      const Icon = qp.icon;
                      return (
                        <Button
                          key={qp.label}
                          variant="outline"
                          size="sm"
                          disabled={streaming}
                          onClick={() => void handleSend(qp.text)}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          <span>{qp.label}</span>
                        </Button>
                      );
                    })}
                  </div>
                }
              />
            ) : (
              <div className="flex flex-col gap-3">
                {turns.map((turn) => (
                  <div
                    key={turn.id}
                    className={
                      turn.role === "user"
                        ? "ml-8 bauhaus-frame bg-[#F5F3EE] p-3"
                        : "mr-4 bauhaus-frame bg-white p-3.5"
                    }
                  >
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <Badge variant={turn.role === "user" ? "default" : "cobalt"}>
                        {turn.role === "user" ? <User className="h-3 w-3" /> : <Bot className="h-3 w-3" />}
                      </Badge>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {turn.tools.map((tl, idx) => (
                          <IconHint key={`${tl.name}-${idx}`} label={tl.reason ?? `${tl.name} (${tl.durationMs ?? 0}ms)`}>
                            <Badge
                              variant={
                                tl.status === "blocked"
                                  ? "vermilion"
                                  : tl.status === "done"
                                    ? "ochre"
                                    : tl.status === "error"
                                      ? "vermilion"
                                      : "paper"
                              }
                            >
                              <Wrench className="h-3 w-3" />
                              <span>{tl.name}</span>
                            </Badge>
                          </IconHint>
                        ))}
                      </div>
                    </div>
                    {turn.role === "assistant" && turn.content ? (
                      <CitedMarkdown text={turn.content} />
                    ) : (
                      <div className="text-sm whitespace-pre-wrap leading-relaxed text-[#141413]">
                        {turn.content || (streaming ? "..." : "")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </ScrollArea>

          <form
            className="flex items-center gap-2 pt-2 border-t-[1.5px] border-[#141413]"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend();
            }}
          >
            <Input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={`输入关于 ${ticker} 的基本面问题...`}
              disabled={streaming}
            />
            <IconHint label="发送问题">
              <Button
                type="submit"
                variant="default"
                size="icon"
                aria-label="发送问题"
                disabled={streaming || !draft.trim()}
              >
                <Send className="h-4 w-4" />
              </Button>
            </IconHint>
          </form>
        </CardContent>
      </Card>

      {/* Right Rail: Neutral-Safe Audit Gauges + Verified Report Memo + Tool Traces */}
      <div className="xl:col-span-5 flex flex-col gap-4">
        <div className="grid grid-cols-3 gap-3 items-stretch">
          <MetricTile
            icon={ShieldCheck}
            value={ver ? `${Math.round(ver.citationCoverage * 100)}%` : "待核验"}
            label="引用覆盖"
            accent={ver ? "cobalt" : "paper"}
            progress={ver ? ver.citationCoverage * 100 : undefined}
          />
          <MetricTile
            icon={Quote}
            value={ver ? `${Math.round(ver.quotePassRate * 100)}%` : "待核验"}
            label="引语核验"
            accent={ver ? "ochre" : "paper"}
            progress={ver ? ver.quotePassRate * 100 : undefined}
          />
          <MetricTile
            icon={Hash}
            value={ver ? `${Math.round(ver.numericPassRate * 100)}%` : "待核验"}
            label="数字复算"
            accent={ver ? (ver.tierViolations > 0 ? "vermilion" : "ink") : "paper"}
            progress={ver ? ver.numericPassRate * 100 : undefined}
          />
        </div>

        <Card className="flex-1 flex flex-col">
          <CardHeader>
            <CardTitle>
              <FileText className="h-4 w-4 text-[#D63B25]" />
              <span>核验档案</span>
            </CardTitle>
            {latestReport && <StatusIcon status={latestReport.verificationStatus} />}
          </CardHeader>
          <CardContent className="p-3.5 flex-1 flex flex-col">
            <Tabs defaultValue="report" className="flex-1 flex flex-col">
              <TabsList className="w-full grid grid-cols-2">
                <TabsTrigger value="report">
                  <FileText className="h-3.5 w-3.5" />
                  <span>研报</span>
                </TabsTrigger>
                <TabsTrigger value="traces">
                  <Wrench className="h-3.5 w-3.5" />
                  <span>工具轨迹 ({bundle?.toolTraces.length ?? 0})</span>
                </TabsTrigger>
              </TabsList>

              <TabsContent value="report" className="flex-1">
                {latestReport ? (
                  <div className="flex flex-col gap-2.5 h-full">
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="paper">{latestReport.asOfDate.slice(0, 10)}</Badge>
                      <Dialog>
                        <DialogTrigger asChild>
                          <Button variant="outline" size="sm">
                            <FileText className="h-3.5 w-3.5" />
                            <span>阅读全文</span>
                          </Button>
                        </DialogTrigger>
                        <DialogContent className="max-h-[82vh] flex flex-col">
                          <DialogTitle>{latestReport.title}</DialogTitle>
                          <ScrollArea className="h-[68vh] mt-3 pr-3">
                            <CitedMarkdown text={latestReport.markdownContent} />
                          </ScrollArea>
                        </DialogContent>
                      </Dialog>
                    </div>
                    <ScrollArea className="h-[380px] bauhaus-frame bg-[#F5F3EE] p-3.5">
                      <CitedMarkdown text={latestReport.markdownContent} />
                    </ScrollArea>
                  </div>
                ) : (
                  <EmptyState
                    icon={FileText}
                    title={`尚未生成 ${ticker} 核验研报`}
                    action={
                      <Button
                        variant="cobalt"
                        size="sm"
                        disabled={busyAction !== null || streaming}
                        onClick={() => void onGenerateReport()}
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>{busyAction === "report" ? "生成中" : "立即生成首份研报"}</span>
                      </Button>
                    }
                  />
                )}
              </TabsContent>

              <TabsContent value="traces" className="flex-1">
                <ScrollArea className="h-[420px]">
                  <div className="flex flex-col gap-2 pr-3">
                    {(bundle?.toolTraces ?? []).map((tr) => (
                      <div key={tr.id} className="bauhaus-frame p-2.5 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {tr.blockedReason ? (
                            <AlertTriangle className="h-4 w-4 text-[#D63B25] shrink-0" />
                          ) : tr.isError ? (
                            <XCircle className="h-4 w-4 text-[#D63B25] shrink-0" />
                          ) : (
                            <CheckCircle2 className="h-4 w-4 text-[#1D4ED8] shrink-0" />
                          )}
                          <span className="text-xs font-bold truncate">{tr.toolName}</span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Badge variant="paper">{tr.latencyMs}ms</Badge>
                          <Badge variant={tr.blockedReason || tr.isError ? "vermilion" : "white"}>
                            {tr.blockedReason ? "已拦截" : tr.isError ? "执行失败" : `${tr.outputChars}字符`}
                          </Badge>
                        </div>
                      </div>
                    ))}
                    {(bundle?.toolTraces.length ?? 0) === 0 && <EmptyState icon={Wrench} title="暂无工具调用记录" />}
                  </div>
                </ScrollArea>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
