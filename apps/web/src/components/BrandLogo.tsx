import { cn } from "@/lib/utils";

interface BrandLogoProps {
  className?: string;
  /** "light" renders white text for use on coral gradients. */
  tone?: "light" | "dark";
}

export function BrandLogo({ className, tone = "dark" }: BrandLogoProps) {
  return (
    <div className={cn("flex items-center gap-2.5", className)}>
      <img
        src="/favicon.svg"
        alt=""
        className="h-10 w-10 rounded-2xl shadow-soft ring-2 ring-white/70"
      />
      <div className="flex flex-col leading-none">
        <span
          className={cn(
            "text-lg font-black tracking-tight",
            tone === "light" ? "text-white" : "text-foreground",
          )}
        >
          ShareTheFun
        </span>
        <span
          className={cn(
            "mt-0.5 text-[11px] font-bold tracking-[0.28em]",
            tone === "light" ? "text-white/80" : "text-primary",
          )}
        >
          一起玩
        </span>
      </div>
    </div>
  );
}
