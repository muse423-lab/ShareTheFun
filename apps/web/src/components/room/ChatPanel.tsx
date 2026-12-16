import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2, MessageCircleHeart, Send } from "lucide-react";

import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { avatarGradient } from "@/components/room/MemberAvatar";
import type { SendChatResult } from "@/hooks/useRoomRealtime";
import { t } from "@/i18n";
import type { Message } from "@/lib/api";
import type { ConnectionStatus } from "@/lib/realtime-client";
import { cn } from "@/lib/utils";

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function StatusPill({ status }: { status: ConnectionStatus }) {
  const effective = status === "idle" ? "connecting" : status;
  const color =
    effective === "open"
      ? "bg-mint"
      : effective === "closed"
        ? "bg-destructive"
        : "bg-honey animate-pulse";
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border-2 border-ink bg-white px-2.5 py-1 text-[10px] font-black text-ink shadow-pop-sm">
      <span className={cn("h-2 w-2 rounded-full", color)} />
      <span className="hidden sm:inline">{t(`room.status.${effective}`)}</span>
    </span>
  );
}

interface ChatPanelProps {
  messages: Message[];
  currentUserId: string;
  status: ConnectionStatus;
  loading: boolean;
  onSend: (text: string) => Promise<SendChatResult>;
}

export function ChatPanel({ messages, currentUserId, status, loading, onSend }: ChatPanelProps) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const value = text.trim();
    if (!value || sending) return;
    setSending(true);
    setSendError(null);
    const result = await onSend(text);
    setSending(false);
    if (result.ok) {
      setText("");
    } else {
      setSendError(result.error ?? t("common.error"));
    }
  }

  const connected = status === "open";

  return (
    <Card className="flex h-[520px] flex-col overflow-hidden p-0 lg:h-auto lg:min-h-0 lg:flex-1">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b-[2.5px] border-ink bg-secondary/50 px-4 py-2.5">
        <h3 className="flex items-center gap-1.5 text-sm font-black">
          <MessageCircleHeart className="h-4 w-4 text-primary" />
          {t("room.chat.title")}
        </h3>
        <StatusPill status={status} />
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {loading && messages.length === 0 ? (
          <p className="py-8 text-center text-xs font-bold text-muted-foreground">
            {t("room.chat.loading")}
          </p>
        ) : messages.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <p className="rounded-2xl border-2 border-dashed border-ink/20 px-4 py-3 text-center text-xs font-bold text-muted-foreground">
              {t("room.chat.empty")}
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const mine = msg.userId === currentUserId;
            const body = typeof msg.content?.text === "string" ? msg.content.text : "";
            const name = msg.displayName ?? msg.username ?? "?";
            return (
              <div
                key={msg.id}
                className={cn("flex items-end gap-2", mine && "flex-row-reverse")}
              >
                {!mine && (
                  <span
                    className={cn(
                      "flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border-2 border-ink bg-gradient-to-br text-[11px] font-black text-ink",
                      avatarGradient(name),
                    )}
                  >
                    {name.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <div className={cn("max-w-[78%]", mine && "text-right")}>
                  {!mine && (
                    <p className="mb-0.5 text-[10px] font-black text-muted-foreground">{name}</p>
                  )}
                  <div
                    className={cn(
                      "inline-block whitespace-pre-wrap break-words rounded-2xl border-2 border-ink px-3 py-1.5 text-left text-sm font-semibold shadow-pop-sm",
                      mine
                        ? "rounded-br-md bg-primary text-white"
                        : "rounded-bl-md bg-white text-ink",
                    )}
                  >
                    {body}
                  </div>
                  <p className="mt-0.5 text-[9px] font-bold text-muted-foreground">
                    {formatTime(msg.createdAt)}
                  </p>
                </div>
              </div>
            );
          })
        )}
      </div>

      {sendError && (
        <p className="shrink-0 px-4 pb-1 text-[11px] font-bold text-destructive">{sendError}</p>
      )}

      <form
        onSubmit={handleSubmit}
        className="flex shrink-0 items-center gap-2 border-t-[2.5px] border-ink bg-secondary/40 p-3"
      >
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t("room.chat.placeholder")}
          maxLength={2000}
          autoComplete="off"
          disabled={sending}
          className="h-10 flex-1"
        />
        <Button
          type="submit"
          size="icon"
          disabled={sending || !text.trim() || !connected}
          aria-label={t("room.chat.send")}
          className="h-10 w-10 shrink-0 rounded-xl"
        >
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </Button>
      </form>
    </Card>
  );
}
