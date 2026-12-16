import * as React from "react";

import { cn } from "@/lib/utils";

export function Input({ className, type = "text", ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      className={cn(
        "flex h-10 w-full rounded-xl border border-white/12 bg-white/[0.04] px-3.5 py-2 text-sm text-foreground outline-none transition-all duration-150",
        "placeholder:text-muted-foreground/65",
        "hover:border-white/20",
        "focus:border-primary/70 focus:bg-white/[0.06] focus:ring-2 focus:ring-primary/25",
        "disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}
