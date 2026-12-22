import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";

const TINTS = ["bg-muted", "bg-secondary"];

/** Deterministic neutral tint derived from a name (flat, no gradient). */
export function avatarGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return TINTS[hash % TINTS.length];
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
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-border font-bold text-foreground",
        !showImage && avatarGradient(displayName),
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
