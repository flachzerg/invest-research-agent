import { useState } from "react";
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function getLocalIsoDate(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function BauhausDatePicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (isoDate: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const parts = value.split("-").map(Number);
  const initialYear = parts[0] || new Date().getFullYear();
  const initialMonth = (parts[1] || new Date().getMonth() + 1) - 1;
  const [viewYear, setViewYear] = useState(initialYear);
  const [viewMonth, setViewMonth] = useState(initialMonth);

  const firstDayOfWeek = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const cells: Array<number | null> = [
    ...Array.from({ length: firstDayOfWeek }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];

  function shiftMonth(delta: number) {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  }

  function selectDay(day: number) {
    const iso = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(day)}`;
    onChange(iso);
    setOpen(false);
  }

  const todayIso = getLocalIsoDate();

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" aria-label="选择截止日期" className="h-9 px-3 gap-2 tabular-nums">
          <CalendarIcon className="h-4 w-4 text-[#1D4ED8]" />
          <span className="font-bold text-xs">{value}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="p-3">
        <div className="flex items-center justify-between mb-2.5">
          <Button variant="outline" size="icon-sm" aria-label="上个月" onClick={() => shiftMonth(-1)}>
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <span className="text-xs font-black tabular-nums">
            {viewYear}-{pad2(viewMonth + 1)}
          </span>
          <Button variant="outline" size="icon-sm" aria-label="下个月" onClick={() => shiftMonth(1)}>
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="grid grid-cols-7 gap-1 mb-1">
          {WEEKDAYS.map((w) => (
            <div key={w} className="text-center text-[10px] font-bold text-[#57534E] py-1">
              {w}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1">
          {cells.map((day, idx) => {
            if (day === null) return <div key={`empty-${idx}`} className="h-7" />;
            const iso = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(day)}`;
            const selected = iso === value;
            const isToday = iso === todayIso;
            return (
              <Button
                key={iso}
                variant={selected ? "cobalt" : isToday ? "ochre" : "ghost"}
                size="icon-sm"
                className={cn("h-7 w-full text-xs tabular-nums", selected && "font-black")}
                onClick={() => selectDay(day)}
              >
                {day}
              </Button>
            );
          })}
        </div>

        <div className="mt-2.5 pt-2 border-t border-[#141413]/20 flex items-center justify-between">
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-[11px]"
            onClick={() => {
              onChange("2025-12-31");
              setViewYear(2025);
              setViewMonth(11);
              setOpen(false);
            }}
          >
            2025-12-31
          </Button>
          <Button
            variant="default"
            size="sm"
            className="h-7 text-[11px]"
            onClick={() => {
              const now = new Date();
              onChange(getLocalIsoDate(now));
              setViewYear(now.getFullYear());
              setViewMonth(now.getMonth());
              setOpen(false);
            }}
          >
            今日
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
