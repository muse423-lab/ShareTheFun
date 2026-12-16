import { cn } from "@/lib/utils";

interface BrandLogoProps {
  className?: string;
  /** "light" renders white text with ink pop shadow for use on sunset gradients. */
  tone?: "light" | "dark";
}

export function BrandLogo({ className, tone = "dark" }: BrandLogoProps) {
  const light = tone === "light";
  return (
    <div className={cn("flex items-center gap-2.5", className)}>
      <img
        src="/icons/logo-mark.svg"
        alt=""
        className="h-11 w-11 -rotate-3 rounded-2xl border-2 border-ink bg-white p-1.5 shadow-pop-sm"
      />
      <div className="flex flex-col leading-none">
        <span
          className={cn("text-xl font-black tracking-tight", light ? "text-white" : "text-ink")}
          style={light ? { textShadow: "2px 2px 0 #3b2328" } : undefined}
        >
          ShareTheFun
        </span>
        <span
          className={cn(
            "mt-1 text-[11px] font-black tracking-[0.3em]",
            light ? "text-honey" : "text-primary",
          )}
          style={light ? { textShadow: "1px 1px 0 #3b2328" } : undefined}
        >
          一起玩
        </span>
      </div>
    </div>
  );
}
