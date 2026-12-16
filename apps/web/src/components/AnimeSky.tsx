import { Sparkles, Star } from "lucide-react";

/** Puffy manga clouds, sun disc and twinkling stars for the page backdrop. */
export function AnimeSky() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="absolute -left-16 -top-20 h-64 w-64 rounded-full border-[3px] border-ink/10 bg-honey/45 blur-[1px]" />

      {/* manga clouds */}
      <div className="absolute left-[5%] top-[7%] h-9 w-36 rounded-full border-2 border-ink/10 bg-white/80" />
      <div className="absolute left-[12%] top-[10%] h-10 w-20 rounded-full border-2 border-ink/10 bg-white/80" />
      <div className="absolute right-[7%] top-[14%] h-8 w-28 rounded-full border-2 border-ink/10 bg-white/75" />
      <div className="absolute right-[15%] top-[16%] h-9 w-16 rounded-full border-2 border-ink/10 bg-white/75" />

      <Star className="animate-twinkle absolute left-[32%] top-[5%] h-5 w-5 fill-honey text-ink" strokeWidth={2} />
      <Star className="animate-twinkle absolute right-[26%] top-[6%] h-4 w-4 fill-sakura text-ink [animation-delay:0.9s]" strokeWidth={2} />
      <Sparkles className="animate-twinkle absolute left-[50%] top-[9%] h-5 w-5 text-primary [animation-delay:1.6s]" />
    </div>
  );
}
