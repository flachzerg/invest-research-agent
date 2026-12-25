import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[2px] border-[1.5px] border-[#141413] text-sm font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] disabled:pointer-events-none disabled:opacity-45 cursor-pointer",
  {
    variants: {
      variant: {
        default: "bg-[#141413] text-[#F5F3EE] hover:bg-[#1D4ED8] hover:border-[#1D4ED8]",
        cobalt: "bg-[#1D4ED8] text-white hover:bg-[#1E40AF]",
        vermilion: "bg-[#D63B25] text-white hover:bg-[#B91C1C]",
        ochre: "bg-[#EAB308] text-[#141413] hover:bg-[#CA8A04]",
        outline: "bg-white text-[#141413] hover:bg-[#F5F3EE]",
        ghost: "border-transparent bg-transparent text-[#141413] hover:bg-[#E8E4DC]",
      },
      size: {
        default: "h-9 px-3.5",
        sm: "h-8 px-2.5 text-xs",
        icon: "h-9 w-9 p-0",
        "icon-sm": "h-7 w-7 p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />;
  },
);
Button.displayName = "Button";
