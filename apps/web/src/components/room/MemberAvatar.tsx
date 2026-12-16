import type { RoomMember } from "@/lib/api";
import { cn } from "@/lib/utils";

const GRADIENTS = [
  "from-primary to-[#ffb38a]",
  "from-sakura-deep to-sakura",
  "from-honey to-[#ffb347]",
  "from-sky to-mint",
  "from-[#b39ddb] to-sakura",
  "from-mint to-sky",
];

/** Deterministic warm gradient derived from a name. */
export function avatarGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return GRADIENTS[hash % GRADIENTS.length];
}

interface MemberAvatarProps {
  member: Pick<RoomMember, "displayName" | "username">;
  size?: "sm" | "md";
  className?: string;
}

export function MemberAvatar({ member, size = "md", className }: MemberAvatarProps) {
  const name = member.displayName || member.username || "?";
  const initial = name.slice(0, 1).toUpperCase();
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-xl border-2 border-ink bg-gradient-to-br font-black text-ink",
        avatarGradient(name),
        size === "sm" ? "h-8 w-8 text-[11px]" : "h-9 w-9 text-xs",
        className,
      )}
      title={name}
    >
      {initial}
    </span>
  );
}
