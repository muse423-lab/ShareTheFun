import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import QRCode from "qrcode";
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  Loader2,
  RefreshCw,
  Share2,
  Users,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { api, ApiError, type RoomInvite } from "@/lib/api";

interface RoomInviteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  code: string;
  roomName: string;
}

/** Invite link dialog: creates a 7-day link, QR code and copy/share actions. */
export function RoomInviteDialog({
  open,
  onOpenChange,
  code,
  roomName,
}: RoomInviteDialogProps) {
  const { toast } = useToast();
  const [invite, setInvite] = useState<RoomInvite | null>(null);
  const [url, setUrl] = useState("");
  const [qr, setQr] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!open) {
      setCopied(false);
      return;
    }
    let cancelled = false;
    setInvite(null);
    setUrl("");
    setQr("");
    setError(null);
    setLoading(true);
    api.rooms
      .createInvite(code)
      .then(async (created) => {
        if (cancelled) return;
        const inviteUrl = `${window.location.origin}/rooms/${encodeURIComponent(created.roomCode)}?invite=${encodeURIComponent(created.token)}`;
        setInvite(created);
        setUrl(inviteUrl);
        try {
          const image = await QRCode.toDataURL(inviteUrl, {
            width: 240,
            margin: 1,
            color: { dark: "#0b1020", light: "#ffffff" },
          });
          if (!cancelled) setQr(image);
        } catch {
          if (!cancelled) setQr("");
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : t("invite.error"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, code, nonce]);

  async function handleCopy() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast(t("invite.copied"), "success");
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast(t("invite.copyFailed"), "error");
    }
  }

  async function handleShare() {
    if (!url) return;
    try {
      await navigator.share({
        title: t("invite.shareTitle", { room: roomName }),
        text: t("invite.shareText", { room: roomName }),
        url,
      });
    } catch {
      // User cancelled native share or it failed; no toast needed.
    }
  }

  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (loading) return;
        onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[88dvh] w-[92vw] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-panel shadow-card focus:outline-none">
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-5 py-4">
            <div className="min-w-0">
              <Dialog.Title className="flex items-center gap-2 text-base font-bold text-foreground">
                <Users className="h-4 w-4 text-primary" />
                {t("invite.title")}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {t("invite.desc", { room: roomName })}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8 shrink-0"
                aria-label={t("common.close")}
                disabled={loading}
              >
                <X className="h-4 w-4" />
              </Button>
            </Dialog.Close>
          </div>

          <div className="flex flex-col gap-4 overflow-y-auto px-5 py-4">
            {loading ? (
              <div className="flex flex-col items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
                <Loader2 className="h-5 w-5 animate-spin text-primary" />
                {t("invite.generating")}
              </div>
            ) : error ? (
              <div className="flex flex-col items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-5 text-center">
                <AlertCircle className="h-5 w-5 text-destructive" />
                <p className="text-xs font-medium text-danger-ink">{error}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setNonce((n) => n + 1)}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t("invite.retry")}
                </Button>
              </div>
            ) : invite ? (
              <>
                <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-surface p-4">
                  {qr ? (
                    <img
                      src={qr}
                      alt={t("invite.qrAlt")}
                      className="h-48 w-48 rounded-xl border border-border bg-white p-2"
                      data-stf-invite-qr
                    />
                  ) : (
                    <div className="flex h-48 w-48 items-center justify-center rounded-xl border border-border bg-surface text-center text-[11px] text-muted-foreground">
                      {t("invite.qrUnavailable")}
                    </div>
                  )}
                  <p className="text-center text-[11px] leading-relaxed text-muted-foreground">
                    {t("invite.expiresAt", {
                      time: new Date(invite.expiresAt).toLocaleString("zh-CN", {
                        month: "2-digit",
                        day: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      }),
                    })}
                  </p>
                </div>

                <div className="flex flex-col gap-1.5">
                  <Input
                    readOnly
                    value={url}
                    aria-label={t("invite.linkLabel")}
                    onFocus={(e) => e.currentTarget.select()}
                    className="h-9 font-mono text-[11px]"
                    data-stf-invite-link
                  />
                  <p className="text-[10px] leading-relaxed text-muted-foreground/80">
                    {t("invite.hint")}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="h-9 gap-1.5"
                    onClick={() => void handleCopy()}
                  >
                    {copied ? (
                      <Check className="h-3.5 w-3.5 text-mint" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {t(copied ? "invite.copiedShort" : "invite.copy")}
                  </Button>
                  {canShare ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="h-9 gap-1.5"
                      onClick={() => void handleShare()}
                    >
                      <Share2 className="h-3.5 w-3.5" />
                      {t("invite.share")}
                    </Button>
                  ) : qr ? (
                    <Button asChild size="sm" variant="secondary" className="h-9 gap-1.5">
                      <a href={qr} download={`ShareTheFun-${invite.roomCode}.png`}>
                        <Download className="h-3.5 w-3.5" />
                        {t("invite.saveQr")}
                      </a>
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="h-9 gap-1.5"
                      onClick={() => setNonce((n) => n + 1)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {t("invite.regenerate")}
                    </Button>
                  )}
                </div>
              </>
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
