import { Gauge, Layers, Scissors, Sparkles } from "lucide-react";
import { EmptyState, IconHint, MetricTile, TierBadge } from "@/components/bauhaus/primitives";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { ContextResponse } from "@/lib/api";

const LAYER_STYLES: Record<
  string,
  {
    label: string;
    segmentBg: string;
    badgeVariant: "default" | "ochre" | "cobalt" | "vermilion";
    barColor: string;
  }
> = {
  system: {
    label: "系统规范",
    segmentBg: "bg-[#141413] text-[#F5F3EE]",
    badgeVariant: "default",
    barColor: "bg-[#141413]",
  },
  memory: {
    label: "记忆卡片",
    segmentBg: "bg-[#EAB308] text-[#141413]",
    badgeVariant: "ochre",
    barColor: "bg-[#EAB308]",
  },
  financial: {
    label: "财务与信号",
    segmentBg: "bg-[#1D4ED8] text-white",
    badgeVariant: "cobalt",
    barColor: "bg-[#1D4ED8]",
  },
  evidence: {
    label: "排序证据池",
    segmentBg: "bg-[#D63B25] text-white",
    badgeVariant: "vermilion",
    barColor: "bg-[#D63B25]",
  },
};

function formatKChars(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;
}

export function ContextView({ data }: { data: ContextResponse | null }) {
  const snap = data?.persistedSnapshot ?? null;
  const preview = data?.livePreview ?? null;

  const metrics = snap
    ? {
        budgetChars: snap.budgetChars,
        totalChars: snap.totalChars,
        systemChars: snap.systemChars,
        memoryChars: snap.memoryChars,
        financialChars: snap.financialChars,
        evidenceChars: snap.evidenceChars,
        prunedCount: snap.prunedCount,
      }
    : preview?.metrics ?? null;

  const layers = metrics
    ? [
        { key: "system", chars: metrics.systemChars },
        { key: "memory", chars: metrics.memoryChars },
        { key: "financial", chars: metrics.financialChars },
        { key: "evidence", chars: metrics.evidenceChars },
      ]
    : [];

  const chunks = snap ? snap.retainedChunks : preview?.retainedChunks ?? [];
  const utilPct =
    metrics && metrics.budgetChars > 0 ? Math.min(100, (metrics.totalChars / metrics.budgetChars) * 100) : 0;
  const maxChunkScore = Math.max(0.01, ...chunks.map((c) => c.contextScore));

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-stretch">
        <MetricTile
          icon={Gauge}
          value={`${utilPct.toFixed(1)}%`}
          label="上下文预算占比"
          sublabel={metrics ? `${formatKChars(metrics.totalChars)} 限 ${formatKChars(metrics.budgetChars)}` : undefined}
          accent="cobalt"
          progress={utilPct}
        />
        <MetricTile
          icon={Layers}
          value={metrics ? metrics.totalChars.toLocaleString() : "0"}
          label="已编译字符数"
          accent="ink"
          progress={utilPct}
        />
        <MetricTile
          icon={Sparkles}
          value={chunks.length}
          label="入选证据片段"
          accent="ochre"
          progress={chunks.length > 0 ? Math.min(100, (chunks.length / 14) * 100) : 0}
        />
        <MetricTile
          icon={Scissors}
          value={metrics?.prunedCount ?? 0}
          label="已裁剪冗余片段"
          accent="vermilion"
          progress={
            metrics && chunks.length + metrics.prunedCount > 0
              ? (metrics.prunedCount / (chunks.length + metrics.prunedCount)) * 100
              : 0
          }
        />
      </div>

      {/* Bauhaus Stacked Horizontal Layer Composition with Matching Legend Colors */}
      <Card>
        <CardHeader>
          <CardTitle>
            <Layers className="h-4 w-4 text-[#1D4ED8]" />
            <span>四层上下文编译结构</span>
          </CardTitle>
          <Badge variant={snap ? "cobalt" : "ochre"}>{snap ? `快照 #${snap.id}` : "实时预编译"}</Badge>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {metrics && metrics.totalChars > 0 ? (
            <>
              <div className="h-10 w-full flex overflow-hidden rounded-[2px] border-[1.5px] border-[#141413] bg-[#F5F3EE]">
                {layers.map((layer) => {
                  const pct = (layer.chars / Math.max(1, metrics.totalChars)) * 100;
                  if (pct <= 0) return null;
                  const st = LAYER_STYLES[layer.key]!;
                  return (
                    <IconHint key={layer.key} label={`${st.label} ${layer.chars.toLocaleString()} 字符 (${pct.toFixed(1)}%)`}>
                      <div
                        style={{ width: `${pct}%` }}
                        className={`h-full flex items-center justify-center text-xs font-bold border-r border-[#141413] last:border-r-0 overflow-hidden px-1 cursor-default ${st.segmentBg}`}
                      >
                        {pct >= 12 ? `${st.label} ${Math.round(pct)}%` : ""}
                      </div>
                    </IconHint>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {layers.map((layer) => {
                  const pct = (layer.chars / Math.max(1, metrics.totalChars)) * 100;
                  const st = LAYER_STYLES[layer.key]!;
                  return (
                    <div key={layer.key} className="bauhaus-frame p-3 flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <Badge variant={st.badgeVariant}>{st.label}</Badge>
                        <span className="text-xs font-black tabular-nums">{layer.chars.toLocaleString()} 字符</span>
                      </div>
                      <Progress
                        value={pct}
                        aria-label={`${st.label} 占比`}
                        indicatorClassName={st.barColor}
                        className="h-2"
                      />
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <EmptyState icon={Layers} title="暂无上下文编译快照" />
          )}
        </CardContent>
      </Card>

      {/* Ranked Evidence Cards with Relative Normalized Score Bars */}
      <Card>
        <CardHeader>
          <CardTitle>
            <Sparkles className="h-4 w-4 text-[#EAB308]" />
            <span>多维排序证据池</span>
          </CardTitle>
          <Badge variant="paper">共 {chunks.length} 条</Badge>
        </CardHeader>
        <CardContent className="p-3.5">
          {chunks.length > 0 ? (
            <ScrollArea className="h-[340px] pr-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {chunks.map((ch) => {
                  const relPct = Math.round((ch.contextScore / maxChunkScore) * 100);
                  return (
                    <div key={ch.chunkId} className="bauhaus-frame p-3 flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Badge variant="default">ev:{ch.chunkId}</Badge>
                          <TierBadge tier={ch.credibilityTier} sourceType={ch.sourceType} />
                          <span className="text-xs font-bold truncate">{ch.sourceName}</span>
                        </div>
                        <Badge variant="cobalt">{ch.contextScore.toFixed(2)}</Badge>
                      </div>
                      <Progress
                        value={relPct}
                        aria-label={`ev:${ch.chunkId} 综合评分`}
                        indicatorClassName="bg-[#1D4ED8]"
                        className="h-1.5"
                      />
                      <div className="text-xs text-[#57534E] leading-relaxed line-clamp-3">{ch.preview}</div>
                    </div>
                  );
                })}
              </div>
            </ScrollArea>
          ) : (
            <EmptyState icon={Sparkles} title="暂无已排序证据片段" />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
