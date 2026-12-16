import type { RoomMember } from "@/lib/api";
import { cn } from "@/lib/utils";

const GRADIENTS = [
  "from-[#6ea8ff] to-[#9be7ff]",
  "from-[#c4b5fd] to-[#ff9ed2]",
  "from-[#7dd3fc] to-[#7ce8d5]",
  "from-[#ff9ed2] to-[#c4b5fd]",
  "from-[#7ce8d5] to-[#6ea8ff]",
  "from-[#9be7ff] to-[#c4b5fd]",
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
        "flex shrink-0 items-center justify-center rounded-full border border-white/15 bg-gradient-to-br font-bold text-[#081226]",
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
