import type { RoomMember } from "@/lib/api";
import { cn } from "@/lib/utils";

const GRADIENTS = [
  "from-[#ff7a59] to-[#ffb38a]",
  "from-[#ff8fa3] to-[#ffb3c6]",
  "from-[#ffc857] to-[#ffd98a]",
  "from-[#7db8e8] to-[#7fd1ae]",
  "from-[#a78bfa] to-[#ff8fa3]",
  "from-[#7fd1ae] to-[#7db8e8]",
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
        "flex shrink-0 items-center justify-center rounded-full border border-white/15 bg-gradient-to-br font-bold text-[#1a1216]",
        avatarGradient(name),
        size === "sm" ? "h-7 w-7 text-[10px]" : "h-9 w-9 text-xs",
        className,
      )}
      title={name}
    >
      {initial}
    </span>
  );
}
