import { cn } from "@/lib/utils";

interface BrandLogoProps {
  className?: string;
  /** Kept for call-site compatibility; on dark surfaces both tones render light text. */
  tone?: "light" | "dark";
}

export function BrandLogo({ className }: BrandLogoProps) {
  return (
    <div className={cn("flex items-center gap-2.5", className)}>
      <img
        src="/icons/logo-mark.svg"
        alt=""
        className="h-9 w-9 rounded-xl border border-white/10 bg-[#eaf1ff] p-1.5 shadow-card"
      />
      <div className="flex flex-col leading-none">
        <span className="text-[15px] font-extrabold tracking-tight text-foreground">
          ShareTheFun
        </span>
        <span className="mt-1 text-[10px] font-semibold tracking-[0.28em] text-primary">
          乐趣分享
        </span>
      </div>
    </div>
  );
}
