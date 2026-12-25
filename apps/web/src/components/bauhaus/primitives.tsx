import type { ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileText,
  MessagesSquare,
  Mic,
  Newspaper,
  Radio,
  ShieldCheck,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export function IconHint({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function MetricTile({
  icon: Icon,
  value,
  label,
  sublabel,
  accent = "ink",
  progress,
}: {
  icon: LucideIcon;
  value: string | number;
  label: string;
  sublabel?: string;
  accent?: "cobalt" | "vermilion" | "ochre" | "ink" | "paper";
  progress?: number;
}) {
  const accentBg =
    accent === "cobalt"
      ? "bg-[#1D4ED8] text-white"
      : accent === "vermilion"
        ? "bg-[#D63B25] text-white"
        : accent === "ochre"
          ? "bg-[#EAB308] text-[#141413]"
          : accent === "paper"
            ? "bg-[#F5F3EE] text-[#141413]"
            : "bg-[#141413] text-[#F5F3EE]";

  const barColor =
    accent === "cobalt"
      ? "bg-[#1D4ED8]"
      : accent === "vermilion"
        ? "bg-[#D63B25]"
        : accent === "ochre"
          ? "bg-[#EAB308]"
          : accent === "paper"
            ? "bg-[#78716C]"
            : "bg-[#141413]";

  return (
    <Card className="overflow-hidden h-full min-h-[104px] flex flex-col justify-between">
      <CardContent className="p-3.5 flex flex-col justify-between gap-2.5 flex-1">
        <div className="flex items-center justify-between gap-2">
          <div
            className={cn(
              "h-8 w-8 rounded-[2px] border-[1.5px] border-[#141413] flex items-center justify-center shrink-0",
              accentBg,
            )}
          >
            <Icon className="h-4 w-4" />
          </div>
          <span className="text-2xl font-black tracking-tight tabular-nums leading-none">{value}</span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#57534E] truncate">{label}</span>
          {sublabel && <span className="text-[11px] font-bold text-[#141413] tabular-nums shrink-0">{sublabel}</span>}
        </div>
        {progress !== undefined ? (
          <Progress value={progress} aria-label={label} indicatorClassName={barColor} className="h-2" />
        ) : (
          <div className="h-2 w-full rounded-[2px] bg-[#F5F3EE] border border-[#141413]/20" />
        )}
      </CardContent>
    </Card>
  );
}

export function TierBadge({ tier, sourceType }: { tier: 1 | 2 | 3 | 4; sourceType?: string }) {
  const isAudioOrVideo = sourceType === "podcast" || sourceType === "youtube";
  const cfg =
    tier === 1
      ? { icon: ShieldCheck, variant: "cobalt" as const, hint: "T1 官方披露" }
      : tier === 2
        ? {
            icon: isAudioOrVideo ? Mic : sourceType === "arxiv" ? FileText : Radio,
            variant: "ochre" as const,
            hint: isAudioOrVideo ? "T2 一手访谈与播客" : "T2 官方发布与研究",
          }
        : tier === 3
          ? { icon: Newspaper, variant: "white" as const, hint: "T3 权威媒体与公开动态" }
          : { icon: MessagesSquare, variant: "vermilion" as const, hint: "T4 社区讨论与线索" };

  const Icon = cfg.icon;
  return (
    <IconHint label={cfg.hint}>
      <Badge variant={cfg.variant} className="px-1.5 py-0.5 shrink-0">
        <Icon className="h-3 w-3" />
        <span>T{tier}</span>
      </Badge>
    </IconHint>
  );
}

export function StatusIcon({ status }: { status: string }) {
  const s = status.toLowerCase();
  if (s === "passed" || s === "success" || s === "active" || s === "confirmed" || s === "joined") {
    return (
      <IconHint label={status}>
        <Badge variant="cobalt" className="px-1.5">
          <CheckCircle2 className="h-3.5 w-3.5" />
        </Badge>
      </IconHint>
    );
  }
  if (s === "passed_with_warnings" || s === "partial_success" || s === "pending") {
    return (
      <IconHint label={status}>
        <Badge variant="ochre" className="px-1.5">
          <AlertTriangle className="h-3.5 w-3.5" />
        </Badge>
      </IconHint>
    );
  }
  if (s === "failed" || s === "error" || s === "departed") {
    return (
      <IconHint label={status}>
        <Badge variant="vermilion" className="px-1.5">
          <XCircle className="h-3.5 w-3.5" />
        </Badge>
      </IconHint>
    );
  }
  return (
    <IconHint label={status}>
      <Badge variant="paper" className="px-1.5">
        <Clock className="h-3.5 w-3.5" />
      </Badge>
    </IconHint>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  action,
  compact = false,
}: {
  icon: LucideIcon;
  title: string;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        "bauhaus-frame bauhaus-grid-bg flex flex-col items-center justify-center gap-3 text-center h-full",
        compact ? "p-4" : "p-7 min-h-[200px]",
      )}
    >
      <div className="h-10 w-10 rounded-[2px] border-[1.5px] border-[#141413] bg-[#EAB308] flex items-center justify-center">
        <Icon className="h-5 w-5 text-[#141413]" />
      </div>
      <div className="text-sm font-bold text-[#141413] max-w-md leading-snug">{title}</div>
      {action}
    </div>
  );
}

/**
 * Renders report markdown text with Bauhaus inline citation badges ([ev:N], [fin:N], [val:case]).
 */
export function CitedMarkdown({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const tokenRe = /(\[(?:ev|fin):\d+\]|\[val:(?:bull|base|bear)\]|\[事实-官方披露\]|\[第三方观点\]|\[系统推断\]|\[未证实线索-仅社区来源\])/gi;

  return (
    <div className="flex flex-col gap-1.5 text-xs leading-relaxed text-[#141413]">
      {lines.map((line, i) => {
        if (!line.trim()) return <div key={i} className="h-1.5" />;
        if (line.startsWith("## ")) {
          return (
            <h4 key={i} className="text-sm font-black mt-3 pb-1 border-b-[1.5px] border-[#141413]">
              {line.slice(3)}
            </h4>
          );
        }
        if (line.startsWith("### ")) {
          return (
            <h5 key={i} className="text-xs font-extrabold mt-2 text-[#1D4ED8]">
              {line.slice(4)}
            </h5>
          );
        }
        const parts = line.split(tokenRe);
        return (
          <p key={i} className="break-words">
            {parts.map((part, idx) => {
              if (/^\[ev:\d+\]$/i.test(part)) {
                return (
                  <Badge key={idx} variant="cobalt" className="mx-0.5 text-[10px] py-0 px-1.5">
                    {part.slice(1, -1)}
                  </Badge>
                );
              }
              if (/^\[fin:\d+\]$/i.test(part) || /^\[val:(?:bull|base|bear)\]$/i.test(part)) {
                return (
                  <Badge key={idx} variant="vermilion" className="mx-0.5 text-[10px] py-0 px-1.5">
                    {part.slice(1, -1)}
                  </Badge>
                );
              }
              if (/^\[(?:事实-官方披露|第三方观点|系统推断|未证实线索-仅社区来源)\]$/.test(part)) {
                const v =
                  part === "[事实-官方披露]"
                    ? "default"
                    : part === "[未证实线索-仅社区来源]"
                      ? "vermilion"
                      : "ochre";
                return (
                  <Badge key={idx} variant={v} className="mr-1 text-[10px] py-0 px-1.5">
                    {part.slice(1, -1)}
                  </Badge>
                );
              }
              return <span key={idx}>{part}</span>;
            })}
          </p>
        );
      })}
    </div>
  );
}
