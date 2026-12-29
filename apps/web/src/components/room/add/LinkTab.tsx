import { AlertTriangle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t, type MessageKey } from "@/i18n";
import { compatibilityWarning } from "@/lib/media-compat";
import type { FileCategory } from "@/lib/room-file-play";
import { cn } from "@/lib/utils";
import type { LinkMediaType } from "./types";

export function LinkTab({
  category,
  busy,
  url,
  setUrl,
  linkType,
  setLinkType,
  direct,
  setDirect,
  duration,
  setDuration,
  detectedLinkTarget,
  onGoParse,
}: {
  category: FileCategory;
  busy: boolean;
  url: string;
  setUrl: (value: string) => void;
  linkType: LinkMediaType;
  setLinkType: (value: LinkMediaType) => void;
  direct: boolean;
  setDirect: (value: boolean) => void;
  duration: string;
  setDuration: (value: string) => void;
  detectedLinkTarget: "bilibili" | "netease" | "qqmusic" | null;
  onGoParse: (target: "bilibili" | "netease" | "qqmusic") => void;
}) {
  const typeOptions: [LinkMediaType, MessageKey][] =
    category === "watch"
      ? [
          ["vod", "room.files.add.type.vod"],
          ["live", "room.files.add.type.live"],
        ]
      : [["audio", "room.files.add.type.audio"]];

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="file-add-url">{t("room.files.field.url")}</Label>
        <Input
          id="file-add-url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={
            category === "listen"
              ? "https://example.com/song.mp3"
              : "https://example.com/video.mp4"
          }
          inputMode="url"
          maxLength={2048}
        />
      </div>
      {compatibilityWarning(url) && (
        <p data-stf-compat-warning className="flex items-start gap-1.5 rounded-lg border border-honey/30 bg-honey/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-honey">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t("media.compat.warning")}；{t("media.compat.hint")}</span>
        </p>
      )}

      {detectedLinkTarget && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/10 px-3.5 py-2.5">
          <p className="min-w-0 flex-1 text-xs text-foreground">
            {t(
              detectedLinkTarget === "bilibili"
                ? "room.files.link.hint.bilibili"
                : detectedLinkTarget === "qqmusic"
                  ? "room.files.link.hint.qqmusic"
                  : "room.files.link.hint.netease",
            )}
          </p>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="h-7 shrink-0"
            onClick={() => onGoParse(detectedLinkTarget)}
          >
            {t("room.files.link.goParse")}
          </Button>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">
            {t("room.files.field.type")}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {typeOptions.map(([value, key]) => (
              <button
                key={value}
                type="button"
                aria-pressed={linkType === value}
                disabled={busy}
                onClick={() => setLinkType(value)}
                className={cn(
                  "h-8 cursor-pointer rounded-lg border px-3 text-xs font-semibold transition-colors disabled:cursor-default",
                  linkType === value
                    ? "border-primary/60 bg-primary/20 text-primary"
                    : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
                )}
              >
                {t(key)}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">
            {t("room.files.field.linkMode")}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ["proxy", "room.files.linkMode.proxy"],
                ["direct", "room.files.linkMode.direct"],
              ] as const
            ).map(([value, key]) => {
              const active = (value === "direct") === direct;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={active}
                  disabled={busy}
                  onClick={() => setDirect(value === "direct")}
                  className={cn(
                    "h-8 cursor-pointer rounded-lg border px-3 text-xs font-semibold transition-colors disabled:cursor-default",
                    active
                      ? "border-primary/60 bg-primary/20 text-primary"
                      : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
                  )}
                >
                  {t(key)}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <p className="-mt-2 text-[11px] leading-relaxed text-muted-foreground/75">
        {t(
          direct
            ? "room.files.linkMode.directHint"
            : "room.files.linkMode.proxyHint",
        )}
      </p>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="file-add-duration">{t("room.files.field.duration")}</Label>
        <Input
          id="file-add-duration"
          type="number"
          min={0}
          step={1}
          value={duration}
          onChange={(e) => setDuration(e.target.value)}
          disabled={linkType === "live"}
          placeholder="0"
          className="max-w-[180px]"
        />
      </div>
    </>
  );
}
