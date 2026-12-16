import * as React from "react";

import { cn } from "@/lib/utils";

export function Input({ className, type = "text", ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      className={cn(
        "flex h-11 w-full rounded-2xl border-2 border-ink bg-white px-4 py-2 text-sm font-semibold text-ink shadow-[3px_3px_0_0_rgba(59,35,40,0.16)] transition-all duration-150 outline-none",
        "placeholder:font-medium placeholder:text-muted-foreground/60",
        "hover:shadow-[3px_3px_0_0_rgba(59,35,40,0.3)]",
        "focus:border-primary focus:shadow-pop focus:ring-4 focus:ring-honey/40",
        "disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-70",
        className,
      )}
      {...props}
    />
  );
}
