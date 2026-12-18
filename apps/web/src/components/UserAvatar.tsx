import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";

const GRADIENTS = [
  "from-[#6ea8ff] to-[#9be7ff]",
  "from-[#c4b5fd] to-[#ff9ed2]",
  "from-[#7dd3fc] to-[#7ce8d5]",
  "from-[#ff9ed2] to-[#c4b5fd]",
  "from-[#7ce8d5] to-[#6ea8ff]",
  "from-[#9be7ff] to-[#c4b5fd]",
];

/** Deterministic cool gradient derived from a name. */
export function avatarGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return GRADIENTS[hash % GRADIENTS.length];
}

export type AvatarSize = "xs" | "sm" | "md" | "lg" | "xl";

const SIZE_CLASSES: Record<AvatarSize, string> = {
  xs: "h-6 w-6 text-[9px]",
  sm: "h-7 w-7 text-[10px]",
  md: "h-9 w-9 text-xs",
  lg: "h-10 w-10 text-sm",
  xl: "h-14 w-14 text-lg",
};

interface UserAvatarProps {
  name: string;
  avatarUrl?: string | null;
  size?: AvatarSize;
  className?: string;
}

/** Avatar image when available, falling back to a gradient initial circle. */
export function UserAvatar({ name, avatarUrl, size = "md", className }: UserAvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  useEffect(() => {
    setFailedUrl(null);
  }, [avatarUrl]);
  const displayName = name || "?";
  const initial = displayName.slice(0, 1).toUpperCase();
  const url = (avatarUrl ?? "").trim();
  const showImage = Boolean(url) && failedUrl !== url;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/15 font-bold text-[#081226]",
        !showImage && `bg-gradient-to-br ${avatarGradient(displayName)}`,
        SIZE_CLASSES[size],
        className,
      )}
      title={displayName}
    >
      {showImage ? (
        <img
          src={url}
          alt=""
          referrerPolicy="no-referrer"
          draggable={false}
          className="h-full w-full select-none object-cover"
          onError={() => setFailedUrl(url)}
        />
      ) : (
        initial
      )}
    </span>
  );
}
