import type { RoomMember } from "@/lib/api";
import { UserAvatar, avatarGradient } from "@/components/UserAvatar";

export { avatarGradient };

interface MemberAvatarProps {
  member: Pick<RoomMember, "displayName" | "username" | "avatarUrl">;
  size?: "sm" | "md";
  className?: string;
}

export function MemberAvatar({ member, size = "md", className }: MemberAvatarProps) {
  const name = member.displayName || member.username || "?";
  return (
    <UserAvatar
      name={name}
      avatarUrl={member.avatarUrl}
      size={size}
      className={className}
    />
  );
}
