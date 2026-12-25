import { ArrowUpRight, Brain, GitBranch, History, Scale, User } from "lucide-react";
import { EmptyState, MetricTile } from "@/components/bauhaus/primitives";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { MemoryResponse } from "@/lib/api";

const SCOPE_LABELS: Record<string, string> = {
  company_aliases: "实体别名映射",
  key_people: "核心人物图谱",
  filter_rules: "信号过滤规则",
  credibility_override: "信源可信度微调",
};

function formatValidFrom(raw: string): string {
  return raw.startsWith("1970-01-01") ? "全局基准" : raw.slice(0, 10);
}

function SemanticRuleBody({ scope, value }: { scope: string; value: unknown }) {
  if (scope === "company_aliases" && value && typeof value === "object") {
    const rec = value as { name?: string; aliases?: string[] };
    return (
      <div className="flex flex-col gap-2">
        {rec.name && <div className="text-xs font-bold text-[#141413]">{rec.name}</div>}
        <div className="flex flex-wrap gap-1.5">
          {(rec.aliases ?? []).map((alias) => (
            <Badge key={alias} variant="paper">
              {alias}
            </Badge>
          ))}
        </div>
      </div>
    );
  }

  if (scope === "key_people" && Array.isArray(value)) {
    return (
      <div className="flex flex-col gap-1.5">
        {value.map((item, idx) => {
          const person = item as { name?: string; role?: string };
          return (
            <div key={idx} className="flex items-center justify-between gap-2 bg-[#F5F3EE] px-2.5 py-1.5 border border-[#141413]/25">
              <div className="flex items-center gap-1.5 min-w-0">
                <User className="h-3.5 w-3.5 text-[#1D4ED8] shrink-0" />
                <span className="text-xs font-bold truncate">{person.name ?? "未知"}</span>
              </div>
              {person.role && <Badge variant="white">{person.role}</Badge>}
            </div>
          );
        })}
      </div>
    );
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>);
    return (
      <div className="flex flex-col gap-2">
        {entries.map(([k, v]) => (
          <div key={k} className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[#57534E] truncate">{k}</span>
              <Badge variant="white">{String(v)}</Badge>
            </div>
            {typeof v === "number" && v > 0 && v <= 1 && (
              <Progress
                value={v * 100}
                aria-label={`${k} 权重`}
                indicatorClassName="bg-[#D63B25]"
                className="h-1.5"
              />
            )}
          </div>
        ))}
      </div>
    );
  }

  return <div className="text-xs text-[#57534E] break-all">{String(value)}</div>;
}

export function MemoryView({
  data,
  onJumpToAgent,
}: {
  data: MemoryResponse | null;
  onJumpToAgent: () => void;
}) {
  const working = data?.workingSessions ?? [];
  const episodic = data?.episodic ?? [];
  const semantic = data?.semantic ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-stretch">
        <MetricTile icon={GitBranch} value={working.length} label="工作记忆会话分支" accent="cobalt" />
        <MetricTile icon={History} value={episodic.length} label="情景记忆历史判断" accent="ochre" />
        <MetricTile icon={Scale} value={semantic.length} label="语义记忆版本规则" accent="vermilion" />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        {/* Column 1: Working Memory (Pi Session Tree) */}
        <Card>
          <CardHeader>
            <CardTitle>
              <GitBranch className="h-4 w-4 text-[#1D4ED8]" />
              <span>工作记忆</span>
            </CardTitle>
            <Badge variant="cobalt">{working.length}</Badge>
          </CardHeader>
          <CardContent className="p-3.5">
            <ScrollArea className="h-[460px] pr-3">
              <div className="flex flex-col gap-3">
                {working.map((sess) => (
                  <div key={sess.sessionId} className="bauhaus-frame p-3 flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="default">{sess.sessionId}</Badge>
                      <Badge variant="paper">{sess.entryCount} 节点</Badge>
                    </div>
                    {sess.latestWorkingState && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="cobalt">工具 {sess.latestWorkingState.toolCallCount ?? 0}</Badge>
                        <Badge variant="ochre">
                          切片 {sess.latestWorkingState.collectedChunkIds?.length ?? 0}
                        </Badge>
                      </div>
                    )}
                    <div className="flex flex-col gap-1 pl-2 border-l-2 border-[#1D4ED8]">
                      {sess.branchNodes.slice(-8).map((node) => (
                        <div key={node.id} className="flex items-center justify-between text-xs">
                          <span className="font-semibold truncate">{node.customType ?? node.type}</span>
                          <Badge variant="white">{node.id.slice(0, 6)}</Badge>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
                {working.length === 0 && (
                  <EmptyState
                    icon={GitBranch}
                    title="发起投研对话后自动记录会话树"
                    action={
                      <Button variant="cobalt" size="sm" onClick={onJumpToAgent}>
                        <span>前往投研对话</span>
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </Button>
                    }
                  />
                )}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>

        {/* Column 2: Episodic Memory Timeline */}
        <Card>
          <CardHeader>
            <CardTitle>
              <History className="h-4 w-4 text-[#EAB308]" />
              <span>情景记忆</span>
            </CardTitle>
            <Badge variant="ochre">{episodic.length}</Badge>
          </CardHeader>
          <CardContent className="p-3.5">
            <ScrollArea className="h-[460px] pr-3">
              <div className="flex flex-col gap-3">
                {episodic.map((ep) => (
                  <div key={ep.id} className="bauhaus-frame p-3 flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="ochre">{ep.asOfDate.slice(0, 10)}</Badge>
                      {ep.reportId && <Badge variant="paper">报告 #{ep.reportId}</Badge>}
                    </div>
                    <div className="text-xs font-semibold leading-relaxed text-[#141413]">{ep.thesisSummary}</div>
                    {ep.keyHypotheses.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {ep.keyHypotheses.slice(0, 3).map((hyp, i) => (
                          <Badge key={i} variant="white" className="max-w-full truncate">
                            {hyp}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                {episodic.length === 0 && (
                  <EmptyState
                    icon={History}
                    title="生成核验研报后沉淀历史假设"
                    action={
                      <Button variant="ochre" size="sm" onClick={onJumpToAgent}>
                        <span>生成研报</span>
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </Button>
                    }
                  />
                )}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>

        {/* Column 3: Semantic Valid-Time Rules */}
        <Card>
          <CardHeader>
            <CardTitle>
              <Scale className="h-4 w-4 text-[#D63B25]" />
              <span>语义记忆</span>
            </CardTitle>
            <Badge variant="vermilion">{semantic.length}</Badge>
          </CardHeader>
          <CardContent className="p-3.5">
            <ScrollArea className="h-[460px] pr-3">
              <div className="flex flex-col gap-2.5">
                {semantic.map((rule) => (
                  <div key={rule.id} className="bauhaus-frame p-3 flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="default">{SCOPE_LABELS[rule.scope] ?? rule.scope}</Badge>
                      <Badge variant="paper">{formatValidFrom(rule.validFrom)}</Badge>
                    </div>
                    <SemanticRuleBody scope={rule.scope} value={rule.memoryValue} />
                  </div>
                ))}
                {semantic.length === 0 && <EmptyState icon={Brain} title="暂无语义规则" />}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
