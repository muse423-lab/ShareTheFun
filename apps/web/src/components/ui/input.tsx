import * as React from "react";

import { cn } from "@/lib/utils";

export function Input({ className, type = "text", ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      className={cn(
        "flex h-11 w-full rounded-2xl border border-input bg-white/85 px-4 py-2 text-sm text-foreground shadow-sm transition-all duration-200 outline-none",
        "placeholder:text-muted-foreground/65",
        "hover:border-primary/35",
        "focus:border-primary focus:bg-white focus:ring-4 focus:ring-primary/15",
        "disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}
