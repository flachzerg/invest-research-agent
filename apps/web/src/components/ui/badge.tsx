import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-[2px] border-[1.5px] border-[#141413] px-2 py-0.5 text-xs font-semibold tabular-nums transition-colors",
  {
    variants: {
      variant: {
        default: "bg-[#141413] text-[#F5F3EE]",
        cobalt: "bg-[#1D4ED8] text-white",
        vermilion: "bg-[#D63B25] text-white",
        ochre: "bg-[#EAB308] text-[#141413]",
        paper: "bg-[#F5F3EE] text-[#141413]",
        white: "bg-white text-[#141413]",
      },
    },
    defaultVariants: {
      variant: "paper",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
