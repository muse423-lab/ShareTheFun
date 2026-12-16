import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-2xl border-2 text-sm font-black transition-all duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-55 active:translate-x-[3px] active:translate-y-[3px] active:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "border-ink bg-primary text-primary-foreground shadow-pop hover:-translate-x-0.5 hover:-translate-y-0.5 hover:bg-primary-deep hover:shadow-[6px_6px_0_0_#3b2328]",
        secondary:
          "border-ink bg-honey text-ink shadow-pop hover:-translate-x-0.5 hover:-translate-y-0.5 hover:bg-[#ffd678] hover:shadow-[6px_6px_0_0_#3b2328]",
        outline:
          "border-ink bg-card text-ink shadow-pop-sm hover:-translate-x-0.5 hover:-translate-y-0.5 hover:bg-secondary hover:shadow-pop",
        ghost:
          "border-transparent text-muted-foreground shadow-none hover:border-ink hover:bg-secondary hover:text-ink hover:shadow-pop-sm",
        link: "border-transparent text-primary shadow-none underline-offset-4 hover:underline active:translate-x-0 active:translate-y-0",
      },
      size: {
        default: "h-11 px-5",
        sm: "h-9 rounded-xl px-4 text-xs",
        lg: "h-12 px-7 text-base",
        icon: "h-10 w-10",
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

export function Button({
  className,
  variant,
  size,
  asChild = false,
  type = "button",
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot : "button";
  return (
    <Comp
      type={asChild ? undefined : type}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export { buttonVariants };
