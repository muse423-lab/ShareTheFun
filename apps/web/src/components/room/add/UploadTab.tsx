import type { ChangeEvent } from "react";
import { Loader2, Upload } from "lucide-react";

import { t } from "@/i18n";
import type { FileCategory } from "@/lib/room-file-play";
import { cn } from "@/lib/utils";

const uploadCardClass =
  "flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-6 text-center transition-colors hover:border-primary/30 hover:bg-white/[0.05]";

export function UploadTab({
  category,
  busy,
  uploading,
  progress,
  watchFiles,
  audioFiles,
  lyricFiles,
  onWatchFile,
  onAudioFile,
  onLyricFile,
}: {
  category: FileCategory;
  busy: boolean;
  uploading: boolean;
  progress: number;
  watchFiles: File[];
  audioFiles: File[];
  lyricFiles: File[];
  onWatchFile: (e: ChangeEvent<HTMLInputElement>) => void;
  onAudioFile: (e: ChangeEvent<HTMLInputElement>) => void;
  onLyricFile: (e: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className="flex flex-1 flex-col rounded-xl border border-dashed border-white/15 bg-white/[0.02] p-4">
      {category === "watch" ? (
        <label
          className={cn(
            "flex flex-1 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg py-10 text-center transition-colors hover:bg-white/[0.03]",
            busy && "pointer-events-none opacity-60",
          )}
        >
          {uploading ? (
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
          ) : (
            <Upload className="h-5 w-5 text-primary" />
          )}
          <span className="text-xs font-semibold text-foreground">
            {uploading
              ? t("media.upload.uploading", { percent: progress })
              : t("media.upload.video")}
          </span>
          <span
            className="line-clamp-2 break-all text-[11px] text-muted-foreground"
            title={
              watchFiles.length > 0
                ? watchFiles.map((f) => f.name).join("\n")
                : undefined
            }
          >
            {watchFiles.length === 0
              ? t("media.upload.hint")
              : watchFiles.length === 1
                ? watchFiles[0].name
                : t("room.files.add.uploadVideoMultiple", {
                    count: watchFiles.length,
                    names: watchFiles.map((f) => f.name).join("、"),
                  })}
          </span>
          <input
            type="file"
            accept="video/*,.mp4,.webm,.mkv,.mov,.m4v"
            multiple
            className="sr-only"
            onChange={onWatchFile}
            disabled={busy}
          />
        </label>
      ) : (
        <div className="flex flex-1 flex-col gap-3">
          <div className="grid flex-1 gap-2 sm:grid-cols-2">
            <label
              className={cn(
                uploadCardClass,
                busy && "pointer-events-none opacity-60",
              )}
            >
              {uploading ? (
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
              ) : (
                <Upload className="h-4 w-4 text-primary" />
              )}
              <span className="text-xs font-semibold text-foreground">
                {uploading
                  ? t("media.upload.uploading", { percent: progress })
                  : t("room.files.add.uploadAudio")}
              </span>
              <span
                className="line-clamp-2 break-all text-[11px] text-muted-foreground"
                title={
                  audioFiles.length > 0
                    ? audioFiles.map((f) => f.name).join("\n")
                    : undefined
                }
              >
                {audioFiles.length === 0
                  ? t("room.files.add.uploadAudioHint")
                  : audioFiles.length === 1
                    ? audioFiles[0].name
                    : t("room.files.add.uploadAudioMultiple", {
                        count: audioFiles.length,
                        names: audioFiles.map((f) => f.name).join("、"),
                      })}
              </span>
              <input
                data-stf-file-audio-input
                type="file"
                accept="audio/*,.mp3,.flac,.wav,.m4a,.ogg,.aac"
                multiple
                className="sr-only"
                onChange={onAudioFile}
                disabled={busy}
              />
            </label>
            <label
              className={cn(
                uploadCardClass,
                busy && "pointer-events-none opacity-60",
              )}
            >
              <Upload className="h-4 w-4 text-primary" />
              <span className="text-xs font-semibold text-foreground">
                {t("room.files.add.uploadLyric")}
              </span>
              <span
                className="line-clamp-2 break-all text-[11px] text-muted-foreground"
                title={
                  lyricFiles.length > 0
                    ? lyricFiles.map((f) => f.name).join("\n")
                    : undefined
                }
              >
                {lyricFiles.length === 0
                  ? t("room.files.add.uploadLyricHint")
                  : lyricFiles.length === 1
                    ? lyricFiles[0].name
                    : t("room.files.add.uploadLyricMultiple", {
                        count: lyricFiles.length,
                        names: lyricFiles.map((f) => f.name).join("、"),
                      })}
              </span>
              <input
                data-stf-file-lyric-input
                type="file"
                accept=".lrc,text/plain"
                multiple
                className="sr-only"
                onChange={onLyricFile}
                disabled={busy}
              />
            </label>
          </div>
          <p className="text-center text-[11px] leading-relaxed text-muted-foreground/75">
            {t("room.files.add.uploadBothHint")}
          </p>
        </div>
      )}
    </div>
  );
}
