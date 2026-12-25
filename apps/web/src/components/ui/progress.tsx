import * as React from "react";
import * as ProgressPrimitive from "@radix-ui/react-progress";
import { cn } from "@/lib/utils";

export interface ProgressProps extends React.ComponentPropsWithoutRef<typeof ProgressPrimitive.Root> {
  indicatorClassName?: string;
}

export const Progress = React.forwardRef<React.ElementRef<typeof ProgressPrimitive.Root>, ProgressProps>(
  ({ className, value, indicatorClassName, ...props }, ref) => {
    const normalizedValue =
      typeof value === "number" && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null;

    return (
      <ProgressPrimitive.Root
        ref={ref}
        value={normalizedValue}
        className={cn(
          "relative h-3 w-full overflow-hidden rounded-[2px] border-[1.5px] border-[#141413] bg-[#F5F3EE]",
          className,
        )}
        {...props}
      >
        <ProgressPrimitive.Indicator
          className={cn("h-full w-full flex-1 bg-[#1D4ED8] transition-all", indicatorClassName)}
          style={{ transform: `translateX(-${100 - (normalizedValue ?? 0)}%)` }}
        />
      </ProgressPrimitive.Root>
    );
  },
);
Progress.displayName = ProgressPrimitive.Root.displayName;
