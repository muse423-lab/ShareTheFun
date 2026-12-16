import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertCircle,
  Check,
  FolderPlus,
  Link2,
  Loader2,
  Upload,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import { api, ApiError } from "@/lib/api";
import { readMediaDuration } from "@/lib/media-meta";
import { categoryLabelKey, type FileCategory } from "@/lib/room-file-play";
import { cn } from "@/lib/utils";

type AddMode = "link" | "upload" | "folder";
type LinkMediaType = "vod" | "live" | "audio";

interface RoomFileAddDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  code: string;
  /** Which file-management tree ("一起看" / "一起听") the content is added to. */
  category: FileCategory;
  /** Folder the new node is created in; null means the category root. */
  parentId: string | null;
  parentName?: string;
  onCreated: () => void;
}

/**
 * "添加" dialog of the room media library: create a folder, add a media link
 * (video / live in the 一起看 tree, audio in the 一起听 tree) or upload a local
 * media file (ephemeral relay). Adding never touches the running stage
 * activity, so content can be added while something is playing.
 */
export function RoomFileAddDialog({
  open,
  onOpenChange,
  code,
  category,
  parentId,
  parentName,
  onCreated,
}: RoomFileAddDialogProps) {
  const [mode, setMode] = useState<AddMode>("link");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [linkType, setLinkType] = useState<LinkMediaType>("vod");
  const [duration, setDuration] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [pending, setPending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setMode("link");
      setName("");
      setUrl("");
      setLinkType(category === "listen" ? "audio" : "vod");
      setDuration("");
      setFile(null);
      setPending(false);
      setUploading(false);
      setProgress(0);
      setError(null);
    }
  }, [open, category]);

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const next = e.target.files?.[0] ?? null;
    setFile(next);
    if (next && !name.trim()) setName(next.name.slice(0, 80));
    e.target.value = "";
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (pending || uploading) return;
    setError(null);

    if (mode === "folder") {
      if (!name.trim()) {
        setError(t("room.files.error.nameRequired"));
        return;
      }
      setPending(true);
      try {
        await api.rooms.createFolder(code, {
          name: name.trim(),
          parentId,
          category,
        });
        onCreated();
        onOpenChange(false);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : t("common.error"));
      } finally {
        setPending(false);
      }
      return;
    }

    if (mode === "link") {
      if (!name.trim()) {
        setError(t("room.files.error.nameRequired"));
        return;
      }
      if (!url.trim()) {
        setError(t("room.files.error.urlRequired"));
        return;
      }
      const mediaType: LinkMediaType = category === "listen" ? "audio" : linkType;
      const dur = Number(duration);
      setPending(true);
      try {
        await api.rooms.createItem(code, {
          name: name.trim(),
          url: url.trim(),
          mediaType,
          duration:
            mediaType === "live" || !Number.isFinite(dur) || dur <= 0 ? 0 : dur,
          parentId,
        });
        onCreated();
        onOpenChange(false);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : t("common.error"));
      } finally {
        setPending(false);
      }
      return;
    }

    // Upload mode: relay the local file first, then register it in the library.
    if (!file) {
      setError(t("room.files.error.fileRequired"));
      return;
    }
    setPending(true);
    setUploading(true);
    setProgress(0);
    try {
      const relay = await api.rooms.uploadRelay(code, file, setProgress);
      const mediaType = category === "listen" ? "audio" : "vod";
      const durationSec = await readMediaDuration(
        relay.url,
        mediaType === "audio" ? "audio" : "video",
      );
      await api.rooms.createItem(code, {
        name: (name.trim() || relay.name).slice(0, 80),
        url: relay.url,
        mediaType,
        duration: durationSec,
        parentId,
      });
      onCreated();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      setUploading(false);
      setPending(false);
    }
  }

  const busy = pending || uploading;
  const submitLabel =
    mode === "folder"
      ? t("room.files.add.submit.folder")
      : mode === "upload"
        ? t("room.files.add.submit.upload")
        : t("room.files.add.submit.link");
  const uploadAccept =
    category === "listen"
      ? "audio/*,.mp3,.flac,.wav,.m4a,.ogg,.aac"
      : "video/*,.mp4,.webm,.mkv,.mov,.m4v";

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[92vh] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-white/10 bg-elevated p-6 shadow-float focus:outline-none sm:p-7">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-xl font-bold tracking-tight">
                {t("room.files.add.title")}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {t("room.files.add.desc")}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label={t("common.close")}>
                <X className="h-4 w-4" />
              </Button>
            </Dialog.Close>
          </div>

          <p className="mt-3 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-white/8 bg-white/[0.03] px-2.5 py-1 text-[11px] text-muted-foreground">
            <span className="shrink-0">{t("room.files.add.location")}</span>
            <span className="truncate font-semibold text-foreground">
              {parentName || t("room.files.root")}
            </span>
            <span className="shrink-0 text-muted-foreground/50">·</span>
            <span className="shrink-0 font-semibold text-primary">
              {t(categoryLabelKey(category))}
            </span>
          </p>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {(
              [
                ["link", "room.files.add.mode.link", Link2],
                ["upload", "room.files.add.mode.upload", Upload],
                ["folder", "room.files.add.mode.folder", FolderPlus],
              ] as const
            ).map(([value, key, Icon]) => (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                disabled={busy}
                onClick={() => {
                  setMode(value);
                  setError(null);
                }}
                className={cn(
                  "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors disabled:cursor-default disabled:opacity-60",
                  mode === value
                    ? "border-primary/60 bg-primary/20 text-primary"
                    : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {t(key)}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-4" noValidate>
            {(mode === "folder" || mode === "link" || mode === "upload") && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="file-add-name">
                  {mode === "folder" ? t("room.files.field.folderName") : t("room.files.field.name")}
                </Label>
                <Input
                  id="file-add-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={
                    mode === "folder"
                      ? t("room.files.field.folderName.placeholder")
                      : t("room.files.field.name.placeholder")
                  }
                  maxLength={80}
                />
              </div>
            )}

            {mode === "link" && (
              <>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="file-add-url">{t("room.files.field.url")}</Label>
                  <Input
                    id="file-add-url"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="https://example.com/video.mp4"
                    inputMode="url"
                    maxLength={2048}
                  />
                </div>
                {category === "watch" ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      {t("room.files.field.type")}
                    </span>
                    {(
                      [
                        ["vod", "room.files.add.type.vod"],
                        ["live", "room.files.add.type.live"],
                      ] as const
                    ).map(([value, key]) => (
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
                ) : (
                  <p className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-mint/25 bg-mint/10 px-2.5 py-1 text-[11px] font-semibold text-mint">
                    {t("room.files.add.type.audio")}
                  </p>
                )}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="file-add-duration">{t("room.files.field.duration")}</Label>
                  <Input
                    id="file-add-duration"
                    type="number"
                    min={0}
                    step={1}
                    value={duration}
                    onChange={(e) => setDuration(e.target.value)}
                    disabled={category === "watch" && linkType === "live"}
                    placeholder="0"
                    className="max-w-[180px]"
                  />
                </div>
              </>
            )}

            {mode === "upload" && (
              <div className="flex flex-col gap-2 rounded-xl border border-dashed border-white/15 bg-white/[0.02] px-3 py-3">
                <label
                  className={cn(
                    "inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-lg border border-white/12 px-3 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-white/[0.06]",
                    busy && "pointer-events-none opacity-60",
                  )}
                >
                  {uploading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  {uploading
                    ? t("media.upload.uploading", { percent: progress })
                    : category === "listen"
                      ? t("media.upload.audio")
                      : t("media.upload.video")}
                  <input
                    type="file"
                    accept={uploadAccept}
                    className="sr-only"
                    onChange={handleFileChange}
                    disabled={busy}
                  />
                </label>
                <span className="break-all text-[11px] text-muted-foreground">
                  {file
                    ? t("room.files.add.uploadSelected", {
                        name: file.name,
                        kind:
                          category === "listen"
                            ? t("room.files.add.type.audio")
                            : t("room.files.add.type.vod"),
                      })
                    : t("media.upload.hint")}
                </span>
              </div>
            )}

            {error && (
              <p
                role="alert"
                className="flex items-center gap-1.5 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-[#ffc3d2]"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                {error}
              </p>
            )}

            <div className="flex items-center justify-end gap-2.5">
              <Dialog.Close asChild>
                <Button type="button" variant="outline" disabled={busy}>
                  {t("common.cancel")}
                </Button>
              </Dialog.Close>
              <Button type="submit" disabled={busy}>
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4" />
                )}
                {submitLabel}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
