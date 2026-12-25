import { useState } from "react";
import {
  Activity,
  ArrowRight,
  Database,
  ExternalLink,
  FileSpreadsheet,
  Play,
  Radar,
  Radio,
  Users,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { EmptyState, IconHint, StatusIcon, TierBadge } from "@/components/bauhaus/primitives";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { CompanyBundleResponse, CompanySummary, EvidenceItem, OverviewResponse } from "@/lib/api";
import { formatCompactUsd } from "@/lib/utils";

function cleanDisplayText(raw: string): string {
  return raw
    .replace(/T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, "")
    .replace(/数据不足\/未知/g, "数据不足")
    .replace(/条\/周/g, "条每周");
}

export function DataEngineView({
  ticker,
  companySummary,
  overview,
  bundle,
  busyAction,
  onRunIngest,
  onRunSignals,
}: {
  ticker: string;
  companySummary: CompanySummary | null;
  overview: OverviewResponse | null;
  bundle: CompanyBundleResponse | null;
  busyAction: string | null;
  onRunIngest: () => Promise<void>;
  onRunSignals: () => Promise<void>;
}) {
  const [selectedEvidence, setSelectedEvidence] = useState<EvidenceItem | null>(null);
  const [selectedPeriodType, setSelectedPeriodType] = useState<string>("QTD");

  const revenueMetrics = (bundle?.financials.metrics ?? []).filter((m) => m.metricName === "revenue");
  const periodOrder = ["QTD", "FY", "YTD"];
  const availablePeriodTypes = Array.from(new Set(revenueMetrics.map((m) => m.periodType))).sort((a, b) => {
    const ia = periodOrder.indexOf(a);
    const ib = periodOrder.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  const activePeriodType = availablePeriodTypes.includes(selectedPeriodType)
    ? selectedPeriodType
    : availablePeriodTypes[0] ?? "QTD";

  const revenueSeries = revenueMetrics
    .filter((m) => m.periodType === activePeriodType)
    .slice(0, 8)
    .reverse()
    .map((m) => ({
      period: m.fiscalPeriod,
      valueB: Number((m.value / 1e9).toFixed(2)),
      yoy: m.yoyPct,
    }));

  const activeSourceCount = (overview?.sources ?? []).filter((s) => s.itemCount > 0).length;
  const totalCompanyChunks = companySummary?.evidenceCount ?? bundle?.evidence.length ?? 0;

  return (
    <div className="flex flex-col gap-4">
      {/* Flat Hairline 3-Stage Bauhaus Pipeline Strip (No Nested Shadows) */}
      <Card>
        <CardHeader>
          <CardTitle>
            <Database className="h-4 w-4 text-[#1D4ED8]" />
            <span>数据引擎流水线</span>
            <Badge variant="paper">PG16</Badge>
          </CardTitle>
          <div className="flex items-center gap-2">
            <IconHint label="增量采集多源数据">
              <Button variant="outline" size="sm" disabled={busyAction !== null} onClick={() => void onRunIngest()}>
                <Radio className="h-3.5 w-3.5" />
                <span>{busyAction === "ingest" ? "..." : "采集"}</span>
              </Button>
            </IconHint>
            <IconHint label="执行 SQL 跨源信号检测">
              <Button variant="ochre" size="sm" disabled={busyAction !== null} onClick={() => void onRunSignals()}>
                <Play className="h-3.5 w-3.5" />
                <span>{busyAction === "signals" ? "..." : "信号"}</span>
              </Button>
            </IconHint>
          </div>
        </CardHeader>

        <CardContent className="grid grid-cols-1 md:grid-cols-11 items-stretch gap-3">
          {/* Stage 1: Multi-Source Adapters */}
          <div className="md:col-span-3 bauhaus-frame bg-[#F5F3EE] p-3.5 flex flex-col justify-between gap-2.5">
            <div className="flex items-center justify-between">
              <div className="h-7 w-7 rounded-[2px] border-[1.5px] border-[#141413] bg-[#1D4ED8] text-white flex items-center justify-center">
                <Radio className="h-3.5 w-3.5" />
              </div>
              <span className="text-2xl font-black tabular-nums">{overview?.counts.sources ?? 0}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold">注册信源</span>
              <Badge variant="cobalt">已入库 {activeSourceCount}</Badge>
            </div>
          </div>

          <div className="hidden md:flex md:col-span-1 items-center justify-center">
            <ArrowRight className="h-5 w-5 text-[#141413]" />
          </div>

          {/* Stage 2: PG16 Storage Hub */}
          <div className="md:col-span-3 bauhaus-frame bg-white p-3.5 flex flex-col justify-between gap-2.5">
            <div className="flex items-center justify-between">
              <div className="h-7 w-7 rounded-[2px] border-[1.5px] border-[#141413] bg-[#141413] text-[#F5F3EE] flex items-center justify-center">
                <Database className="h-3.5 w-3.5" />
              </div>
              <span className="text-2xl font-black tabular-nums">
                {(overview?.counts.evidence_chunks ?? 0).toLocaleString()}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold">全库证据切片</span>
              <Badge variant="ochre">
                {ticker} {totalCompanyChunks}
              </Badge>
            </div>
          </div>

          <div className="hidden md:flex md:col-span-1 items-center justify-center">
            <ArrowRight className="h-5 w-5 text-[#141413]" />
          </div>

          {/* Stage 3: Signal Engine */}
          <div className="md:col-span-3 bauhaus-frame bg-[#F5F3EE] p-3.5 flex flex-col justify-between gap-2.5">
            <div className="flex items-center justify-between">
              <div className="h-7 w-7 rounded-[2px] border-[1.5px] border-[#141413] bg-[#D63B25] text-white flex items-center justify-center">
                <Radar className="h-3.5 w-3.5" />
              </div>
              <span className="text-2xl font-black tabular-nums">{bundle?.signals.length ?? 0}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold">{ticker} 活跃信号</span>
              <Badge variant="white">全库 {overview?.counts.signals ?? 0}</Badge>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Financials Chart + Signals Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <Card className="xl:col-span-7">
          <CardHeader>
            <CardTitle>
              <FileSpreadsheet className="h-4 w-4 text-[#1D4ED8]" />
              <span>{ticker} 财务趋势</span>
              {availablePeriodTypes.length > 0 && <Badge variant="cobalt">{activePeriodType}</Badge>}
            </CardTitle>
            <div className="flex items-center gap-1.5">
              {availablePeriodTypes.length > 1 &&
                availablePeriodTypes.map((pt) => (
                  <Button
                    key={pt}
                    variant={pt === activePeriodType ? "cobalt" : "outline"}
                    size="sm"
                    className="h-7 px-2 text-[11px]"
                    onClick={() => setSelectedPeriodType(pt)}
                  >
                    {pt}
                  </Button>
                ))}
              {bundle?.company.isPublic === false ? (
                <Badge variant="ochre">非上市</Badge>
              ) : (
                <Badge variant="paper">{bundle?.financials.metrics.length ?? 0} 指标</Badge>
              )}
            </div>
          </CardHeader>
          <CardContent>
            {bundle?.financials.dataGap ? (
              <EmptyState
                compact
                icon={FileSpreadsheet}
                title={cleanDisplayText(bundle.financials.dataGapReason ?? "暂无已披露结构化财报")}
                action={
                  bundle.company.isPublic ? (
                    <Button variant="outline" size="sm" disabled={busyAction !== null} onClick={() => void onRunIngest()}>
                      <Radio className="h-3.5 w-3.5" />
                      <span>同步财报数据</span>
                    </Button>
                  ) : undefined
                }
              />
            ) : revenueSeries.length > 0 ? (
              <div className="h-[240px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={revenueSeries} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E4E0D8" />
                    <XAxis dataKey="period" tick={{ fontSize: 11, fill: "#141413" }} />
                    <YAxis tick={{ fontSize: 11, fill: "#141413" }} unit="B" />
                    <RechartsTooltip
                      formatter={(val: number) => [`$${val}B`, "营收"]}
                      contentStyle={{ border: "1.5px solid #141413", borderRadius: 2, background: "#FFF" }}
                    />
                    <Bar dataKey="valueB" fill="#1D4ED8" stroke="#141413" strokeWidth={1.5} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState compact icon={FileSpreadsheet} title="暂无已披露营收序列" />
            )}
          </CardContent>
        </Card>

        <Card className="xl:col-span-5">
          <CardHeader>
            <CardTitle>
              <Activity className="h-4 w-4 text-[#D63B25]" />
              <span>跨源变化信号</span>
            </CardTitle>
            <Badge variant="vermilion">{bundle?.signals.length ?? 0}</Badge>
          </CardHeader>
          <CardContent className="p-3.5">
            <ScrollArea className="h-[240px] pr-3">
              <div className="flex flex-col gap-2.5">
                {(bundle?.signals ?? []).map((sig) => (
                  <div key={sig.id} className="bauhaus-frame p-3 flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Badge variant="default">{sig.signalType}</Badge>
                        <TierBadge tier={sig.bestCredibilityTier} />
                      </div>
                      <Badge variant="ochre">{Math.round(sig.confidence * 100)}%</Badge>
                    </div>
                    <Progress
                      value={sig.confidence * 100}
                      aria-label={`${sig.signalType} 置信度`}
                      className="h-2"
                      indicatorClassName={sig.bestCredibilityTier === 4 ? "bg-[#D63B25]" : "bg-[#1D4ED8]"}
                    />
                    <div className="text-xs font-medium text-[#141413] leading-snug">
                      {cleanDisplayText(sig.whatHappened)}
                    </div>
                  </div>
                ))}
                {(bundle?.signals.length ?? 0) === 0 && (
                  <EmptyState compact icon={Radar} title="当前截止日无活跃信号" />
                )}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>
      </div>

      {/* Bottom Row: Evidence Explorer Table + Tabbed Sources/People/Metrics */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <Card className="xl:col-span-8">
          <CardHeader>
            <CardTitle>
              <Database className="h-4 w-4" />
              <span>{ticker} 证据切片</span>
            </CardTitle>
            <IconHint label={`当前展示最新 ${bundle?.evidence.length ?? 0} 条，公司库总计 ${totalCompanyChunks} 条`}>
              <Badge variant="paper">
                展示 {bundle?.evidence.length ?? 0} 共 {totalCompanyChunks}
              </Badge>
            </IconHint>
          </CardHeader>
          <CardContent className="p-0">
            <ScrollArea className="h-[310px]">
              <Table>
                <TableHeader className="sticky top-0 z-10 bg-[#F5F3EE]">
                  <TableRow>
                    <TableHead>编号</TableHead>
                    <TableHead>层级</TableHead>
                    <TableHead>来源</TableHead>
                    <TableHead>日期</TableHead>
                    <TableHead>片段预览</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(bundle?.evidence ?? []).map((ev) => (
                    <TableRow
                      key={ev.chunkId}
                      className="cursor-pointer"
                      onClick={() => setSelectedEvidence(ev)}
                    >
                      <TableCell className="font-bold">ev:{ev.chunkId}</TableCell>
                      <TableCell>
                        <TierBadge tier={ev.credibilityTier} sourceType={ev.sourceType} />
                      </TableCell>
                      <TableCell className="font-semibold max-w-[140px] truncate">{ev.sourceName}</TableCell>
                      <TableCell>{ev.publishedAt.slice(0, 10)}</TableCell>
                      <TableCell className="max-w-[320px] truncate">{ev.quoteText}</TableCell>
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <IconHint label="打开原文链接">
                          <Button variant="ghost" size="icon-sm" aria-label="打开原文链接" asChild>
                            <a href={ev.url} target="_blank" rel="noreferrer">
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          </Button>
                        </IconHint>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </ScrollArea>
          </CardContent>
        </Card>

        <Card className="xl:col-span-4">
          <CardHeader>
            <CardTitle>
              <Users className="h-4 w-4 text-[#EAB308]" />
              <span>信源与结构化索引</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3.5">
            <Tabs defaultValue="sources">
              <TabsList className="w-full grid grid-cols-3">
                <TabsTrigger value="sources">信源</TabsTrigger>
                <TabsTrigger value="people">人物</TabsTrigger>
                <TabsTrigger value="metrics">指标</TabsTrigger>
              </TabsList>

              <TabsContent value="sources">
                <ScrollArea className="h-[245px] pr-3">
                  <div className="flex flex-col gap-2">
                    {(overview?.sources ?? []).map((src) => (
                      <div key={src.id} className="bauhaus-frame px-3 py-2 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <TierBadge tier={src.credibilityTier} sourceType={src.sourceType} />
                          <span className="text-xs font-semibold truncate">{src.name}</span>
                        </div>
                        <Badge variant={src.itemCount > 0 ? "cobalt" : "paper"}>{src.itemCount}</Badge>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              </TabsContent>

              <TabsContent value="people">
                <ScrollArea className="h-[245px] pr-3">
                  <div className="flex flex-col gap-2">
                    {(bundle?.people ?? []).map((p) => (
                      <div key={p.id} className="bauhaus-frame bg-[#F5F3EE] px-3 py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-bold truncate">{p.personName}</div>
                          <div className="text-[11px] text-[#57534E] truncate">{p.role ?? p.summary}</div>
                        </div>
                        <StatusIcon status={p.changeType} />
                      </div>
                    ))}
                    {(bundle?.people.length ?? 0) === 0 && <EmptyState compact icon={Users} title="暂无人物变动记录" />}
                  </div>
                </ScrollArea>
              </TabsContent>

              <TabsContent value="metrics">
                <ScrollArea className="h-[245px] pr-3">
                  <div className="flex flex-col gap-2">
                    {(bundle?.financials.metrics ?? []).slice(0, 12).map((m) => (
                      <div key={m.metricId} className="bauhaus-frame px-3 py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-bold truncate">{m.metricName}</div>
                          <div className="text-[11px] text-[#57534E]">{m.fiscalPeriod}</div>
                        </div>
                        <Badge variant="cobalt">
                          {m.unit === "USD" ? formatCompactUsd(m.value) : `${m.value}${m.unit}`}
                        </Badge>
                      </div>
                    ))}
                    {(bundle?.financials.metrics.length ?? 0) === 0 && (
                      <EmptyState compact icon={FileSpreadsheet} title="暂无结构化指标" />
                    )}
                  </div>
                </ScrollArea>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>

      {/* Full Evidence Chunk Preview Dialog */}
      <Dialog open={selectedEvidence !== null} onOpenChange={(open) => !open && setSelectedEvidence(null)}>
        <DialogContent>
          {selectedEvidence && (
            <div className="flex flex-col gap-3">
              <DialogTitle>{selectedEvidence.title || selectedEvidence.sourceName}</DialogTitle>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="default">ev:{selectedEvidence.chunkId}</Badge>
                <TierBadge tier={selectedEvidence.credibilityTier} sourceType={selectedEvidence.sourceType} />
                <Badge variant="paper">{selectedEvidence.publishedAt.slice(0, 10)}</Badge>
                <Badge variant="white">{selectedEvidence.locationRef}</Badge>
              </div>
              <ScrollArea className="max-h-[340px] bauhaus-frame bg-[#F5F3EE] p-3.5">
                <p className="text-sm leading-relaxed whitespace-pre-wrap">{selectedEvidence.quoteText}</p>
              </ScrollArea>
              <div className="flex justify-end">
                <Button variant="cobalt" size="sm" asChild>
                  <a href={selectedEvidence.url} target="_blank" rel="noreferrer">
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>访问原文</span>
                  </a>
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
