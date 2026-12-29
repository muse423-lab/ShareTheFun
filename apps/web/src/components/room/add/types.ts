import type { RoomFile } from "@/lib/api";
import type { FileCategory } from "@/lib/room-file-play";

export type AddMode =
  | "link"
  | "upload"
  | "folder"
  | "bilibili"
  | "netease"
  | "iptv"
  | "qqmusic"
  | "hongguo"
  | "cloud";

export type LinkMediaType = "vod" | "live" | "audio";

export interface AddSourceContext {
  open: boolean;
  initialMode: AddMode;
  code: string;
  category: FileCategory;
  parentId: string | null;
  parentName?: string;
  /** Dialog-session folder cache shared by all sources; cleared on each open. */
  folderCache: Map<string, string>;
  onCreated: () => void;
  onOpenChange: (open: boolean) => void;
  onPlayCreated?: (file: RoomFile) => void | Promise<void>;
  setError: (message: string | null) => void;
  /** Acquire the dialog-wide single-flight write lock. */
  beginBusy: (options?: { uploading?: boolean }) => boolean;
  endBusy: () => void;
  isBusy: () => boolean;
  setProgress: (percent: number) => void;
  fetchLatestFiles: () => Promise<RoomFile[]>;
}
