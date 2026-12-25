import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Cloud,
  Disc3,
  Film,
  Globe,
  Link2,
  Loader2,
  Music2,
  Search,
  Tv,
  Upload,
  X,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t, type MessageKey } from "@/i18n";
import {
  api,
  ApiError,
  type BilibiliResolveResponse,
  type HongguoDrama,
  type HongguoEpisode,
  type IptvChannel,
  type BilibiliSearchItem,
  type NeteaseResolveResponse,
  type NeteaseSearchItem,
  type NeteaseSong,
  type QqResolveResponse,
  type QqSearchItem,
  type QqSong,
  type RoomFile,
} from "@/lib/api";
import { compatibilityWarning } from "@/lib/media-compat";
import { readMediaDuration } from "@/lib/media-meta";
import {
  currentHongguoFolderId,
  findHongguoFolderId,
  hongguoFolderCacheKey,
  hongguoFolderName,
} from "@/lib/hongguo-folder";
import {
  categoryLabelKey,
  clampToListenCapacity,
  MAX_LISTEN_DIRECTORY_ENTRIES,
  type FileCategory,
} from "@/lib/room-file-play";
import { cn } from "@/lib/utils";
import {
  BilibiliParsePanel,
  bilibiliCandidatesFromResolve,
  type BilibiliCandidate,
  type BilibiliSelection,
  type LinkPlaybackMode,
} from "./BilibiliParsePanel";
import {
  NeteaseParsePanel,
  neteaseSelectionKey,
  type NeteaseSelection,
} from "./NeteaseParsePanel";
import {
  CloudStoragePicker,
  MAX_CLOUD_PICKER_FILES,
  type CloudPickerSelection,
} from "./CloudStoragePicker";
import {
  MAX_QQ_PLAYLIST_SELECTION,
  QQMusicParsePanel,
  qqMusicSelectionKey,
  type QQMusicSelection,
} from "./QQMusicParsePanel";
import {
  BilibiliSearchPanel,
  NeteaseSearchPanel,
  QqSearchPanel,
  type BilibiliSearchType,
  type MusicSearchType,
} from "./SearchResultPanels";
import {
  HongguoSearchPanel,
  hongguoEpisodeKey,
  hongguoItemName,
  hongguoPageUrl,
  type HongguoDetailState,
  type HongguoEpisodeSelection,
} from "./HongguoSearchPanel";

type AddMode =
  | "link"
  | "upload"
  | "folder"
  | "bilibili"
  | "netease"
  | "iptv"
  | "qqmusic"
  | "hongguo"
  | "cloud";
type LinkMediaType = "vod" | "live" | "audio";

const IPTV_DEFAULT_URL = "https://iptv-org.github.io/iptv/index.m3u";
const IPTV_PAGE_SIZE = 100;

function stripExt(fileName: string): string {
  return fileName.replace(/\.[a-z0-9]{1,8}$/i, "") || fileName;
}

function looksLikeBilibili(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^(https?:\/\/)?(www\.|m\.)?bilibili\.com\//i.test(trimmed)) return true;
  if (/^(https?:\/\/)?(b23\.tv|bili2233\.cn)\//i.test(trimmed)) return true;
  if (/^BV[0-9A-Za-z]{10}$/.test(trimmed)) return true;
  if (/^(?:ep|ss)\d{1,12}$/i.test(trimmed)) return true;
  if (/(?:^|[^0-9a-z])(?:ep|ss)\d{1,12}(?:[^0-9a-z]|$)/i.test(trimmed)) return true;
  return /^https?:\/\//i.test(trimmed) && /BV[0-9A-Za-z]{10}/.test(trimmed);
}

function looksLikeNetease(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^\d{3,}$/.test(trimmed)) return true;
  if (/music\.163\.com/i.test(trimmed)) return true;
  return /(?:^|[?#&/])(?:song|playlist)\?(?:[^#]*?&)?id=\d+/i.test(trimmed);
}

function looksLikeQQMusic(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/y\.qq\.com|qqmusic\.qq\.com/i.test(trimmed)) return true;
  return /^[0-9A-Za-z]{8,24}$/.test(trimmed) && /[A-Za-z]/.test(trimmed);
}

function isBilibiliParseInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (looksLikeBilibili(trimmed)) return true;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/^(?:av|BV|ep|ss)[0-9A-Za-z]+$/i.test(trimmed)) return true;
  return false;
}

function isNeteaseParseInput(raw: string): boolean {
  const trimmed = raw.trim();
  return looksLikeNetease(trimmed) || /^https?:\/\//i.test(trimmed);
}

function isQqParseInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/(?:y\.qq\.com|qqmusic\.qq\.com)/i.test(trimmed)) return true;
  if (/^\d{5,20}$/.test(trimmed)) return true;
  // QQ Music song mids are short alphanumeric ids containing digits; plain
  // English words should stay keyword searches.
  return /^[0-9A-Za-z]{10,20}$/.test(trimmed) && /\d/.test(trimmed);
}

function biliSearchKey(item: BilibiliSearchItem): string {
  if (item.kind === "video") return `video:${item.bvid ?? ""}`;
  if (item.kind === "live") return `live:${item.liveRoomId ?? ""}`;
  return `bangumi:${item.seasonId ?? ""}`;
}

type ModeSelection = { selected: boolean; mode?: LinkPlaybackMode };

/** Drop per-item mode overrides so every item follows the batch default. */
function withoutModeOverrides<T extends ModeSelection>(
  record: Record<string, T>,
): Record<string, T> {
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    next[key] = { ...value, mode: undefined };
  }
  return next;
}

function pageHint(raw: string): number {
  const m = raw.match(/[?&]p=(\d+)/i);
  const n = m ? Number(m[1]) : 1;
  return Number.isFinite(n) && n > 0 ? n : 1;
}

const uploadCardClass =
  "flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-6 text-center transition-colors hover:border-primary/30 hover:bg-white/[0.05]";

interface RoomFileAddDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  code: string;
  /** Which file-management tree ("一起看" / "一起听") the content is added to. */
  category: FileCategory;
  /** Folder the new node is created in; null means the category root. */
  parentId: string | null;
  parentName?: string;
  /** Remaining direct children allowed in a music (listen) directory. */
  listenRemaining?: number;
  /** Mode selected when the dialog opens (link / upload / folder). */
  initialMode?: AddMode;
  onCreated: () => void;
  /** Optional add-and-play callback for single search results. */
  onPlayCreated?: (file: RoomFile) => void | Promise<void>;
}

/**
 * "添加到文件管理" dialog. Clicking 添加 opens the link/upload tabs for the
 * current tree; Bilibili (watch tree) and NetEase (listen tree) have their own
 * dedicated parse tabs. The 新建文件夹 button opens this dialog with
 * initialMode="folder" (tab bar hidden). Adding never interrupts playback.
 */
export function RoomFileAddDialog({
  open,
  onOpenChange,
  code,
  category,
  parentId,
  parentName,
  listenRemaining,
  initialMode = "link",
  onCreated,
  onPlayCreated,
}: RoomFileAddDialogProps) {
  const [mode, setMode] = useState<AddMode>(initialMode);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [linkType, setLinkType] = useState<LinkMediaType>(
    category === "listen" ? "audio" : "vod",
  );
  const [linkDirect, setLinkDirect] = useState(false);

  const [biliInput, setBiliInput] = useState("");
  const [biliInfo, setBiliInfo] = useState<BilibiliResolveResponse | null>(null);
  const [biliLoading, setBiliLoading] = useState(false);
  const [biliError, setBiliError] = useState<string | null>(null);
  const [biliSelections, setBiliSelections] = useState<Record<string, BilibiliSelection>>({});
  const [biliBatchMode, setBiliBatchMode] = useState<LinkPlaybackMode>("proxy");
  const biliReqRef = useRef(0);

  const [neteaseInput, setNeteaseInput] = useState("");
  const [neteaseInfo, setNeteaseInfo] = useState<NeteaseResolveResponse | null>(null);
  const [neteaseLoading, setNeteaseLoading] = useState(false);
  const [neteaseError, setNeteaseError] = useState<string | null>(null);
  const [neteaseSelections, setNeteaseSelections] = useState<Record<string, NeteaseSelection>>({});
  const [neteaseBatchMode, setNeteaseBatchMode] = useState<LinkPlaybackMode>("proxy");
  const neteaseReqRef = useRef(0);

  const [qqInput, setQqInput] = useState("");
  const [qqInfo, setQqInfo] = useState<QqResolveResponse | null>(null);
  const [qqLoading, setQqLoading] = useState(false);
  const [qqError, setQqError] = useState<string | null>(null);
  const [qqSelections, setQqSelections] = useState<Record<string, QQMusicSelection>>({});
  const [qqBatchMode, setQqBatchMode] = useState<LinkPlaybackMode>("proxy");
  const qqReqRef = useRef(0);

  const [iptvSource, setIptvSource] = useState(IPTV_DEFAULT_URL);
  const [iptvLoadedUrl, setIptvLoadedUrl] = useState(IPTV_DEFAULT_URL);
  const [iptvQuery, setIptvQuery] = useState("");
  const [iptvQueryDebounced, setIptvQueryDebounced] = useState("");
  const [iptvGroup, setIptvGroup] = useState("");
  const [iptvItems, setIptvItems] = useState<IptvChannel[]>([]);
  const [iptvGroups, setIptvGroups] = useState<string[]>([]);
  const [iptvTotal, setIptvTotal] = useState(0);
  const [iptvLoading, setIptvLoading] = useState(false);
  const [iptvLoadingMore, setIptvLoadingMore] = useState(false);
  const [iptvError, setIptvError] = useState<string | null>(null);
  const [iptvSelected, setIptvSelected] = useState<Record<string, IptvChannel>>({});
  const [iptvBatchMode, setIptvBatchMode] = useState<LinkPlaybackMode>("proxy");
  const [iptvReload, setIptvReload] = useState(0);
  const iptvReqRef = useRef(0);

  const [cloudSelection, setCloudSelection] = useState<CloudPickerSelection | null>(null);

  const [biliSearch, setBiliSearch] = useState<{
    query: string;
    type: BilibiliSearchType;
    page: number;
    items: BilibiliSearchItem[];
    hasMore: boolean;
  } | null>(null);
  const [biliSearchSelections, setBiliSearchSelections] = useState<
    Record<string, BilibiliSelection>
  >({});
  const [biliSearchLoadingMore, setBiliSearchLoadingMore] = useState(false);
  const [biliAddingKey, setBiliAddingKey] = useState<string | null>(null);

  const [neteaseSearch, setNeteaseSearch] = useState<{
    query: string;
    type: MusicSearchType;
    page: number;
    items: NeteaseSearchItem[];
    hasMore: boolean;
  } | null>(null);
  const [neteaseSearchType, setNeteaseSearchType] = useState<MusicSearchType>("song");
  const [neteaseSearchLoadingMore, setNeteaseSearchLoadingMore] = useState(false);
  const [neteaseAddingKey, setNeteaseAddingKey] = useState<string | null>(null);

  const [qqSearch, setQqSearch] = useState<{
    query: string;
    type: MusicSearchType;
    page: number;
    items: QqSearchItem[];
    hasMore: boolean;
  } | null>(null);
  const [qqSearchType, setQqSearchType] = useState<MusicSearchType>("song");
  const [qqSearchLoadingMore, setQqSearchLoadingMore] = useState(false);
  const [qqAddingKey, setQqAddingKey] = useState<string | null>(null);

  const [hongguoEnabled, setHongguoEnabled] = useState(false);
  const hongguoConfigReqRef = useRef(0);
  const [hgInput, setHgInput] = useState("");
  const [hgSearch, setHgSearch] = useState<{
    query: string;
    page: number;
    items: HongguoDrama[];
    hasMore: boolean;
  } | null>(null);
  const [hgLoading, setHgLoading] = useState(false);
  const [hgLoadingMore, setHgLoadingMore] = useState(false);
  const [hgError, setHgError] = useState<string | null>(null);
  const [hgLoadMoreError, setHgLoadMoreError] = useState<string | null>(null);
  const [hgDetails, setHgDetails] = useState<Record<string, HongguoDetailState>>({});
  const [hgExpandedId, setHgExpandedId] = useState<string | null>(null);
  const [hgSelections, setHgSelections] = useState<Record<string, HongguoEpisodeSelection>>({});
  const [hgAddingKey, setHgAddingKey] = useState<string | null>(null);
  const hgReqRef = useRef(0);
  const hgEpisodeSeqRef = useRef(0);
  const hgDetailTokensRef = useRef<Record<string, number>>({});
  const hgFolderCacheRef = useRef<Map<string, string>>(new Map());

  const hgSelectedEpisodes = useMemo(() => {
    const selected: {
      drama: HongguoDrama;
      episode: HongguoEpisode;
      title: string;
    }[] = [];
    if (!hgSearch) return selected;
    for (const drama of hgSearch.items) {
      const detail = hgDetails[drama.id];
      if (!detail?.data) continue;
      for (const episode of detail.data.episodes ?? []) {
        if (episode.locked) continue;
        if (hgSelections[hongguoEpisodeKey(drama.id, episode.id)]?.selected) {
          selected.push({
            drama,
            episode,
            title: detail.data.title || drama.title,
          });
        }
      }
    }
    return selected;
  }, [hgSearch, hgDetails, hgSelections]);

  const [duration, setDuration] = useState("");
  const [watchFiles, setWatchFiles] = useState<File[]>([]);
  const [audioFiles, setAudioFiles] = useState<File[]>([]);
  const [lyricFiles, setLyricFiles] = useState<File[]>([]);
  const [pending, setPending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setName("");
      setUrl("");
      setLinkType(category === "listen" ? "audio" : "vod");
      setLinkDirect(false);
      biliReqRef.current++;
      setBiliInput("");
      setBiliInfo(null);
      setBiliLoading(false);
      setBiliError(null);
      setBiliSelections({});
      setBiliBatchMode("proxy");
      neteaseReqRef.current++;
      setNeteaseInput("");
      setNeteaseInfo(null);
      setNeteaseLoading(false);
      setNeteaseError(null);
      setNeteaseSelections({});
      setNeteaseBatchMode("proxy");
      qqReqRef.current++;
      setQqInput("");
      setQqInfo(null);
      setQqLoading(false);
      setQqError(null);
      setQqSelections({});
      setQqBatchMode("proxy");
      iptvReqRef.current++;
      setIptvSource(IPTV_DEFAULT_URL);
      setIptvLoadedUrl(IPTV_DEFAULT_URL);
      setIptvQuery("");
      setIptvQueryDebounced("");
      setIptvGroup("");
      setIptvItems([]);
      setIptvGroups([]);
      setIptvTotal(0);
      setIptvLoading(false);
      setIptvLoadingMore(false);
      setIptvError(null);
      setIptvSelected({});
      setIptvBatchMode("proxy");
      setIptvReload(0);
      setCloudSelection(null);
      setBiliSearch(null);
      setBiliSearchSelections({});
      setBiliSearchLoadingMore(false);
      setBiliAddingKey(null);
      setNeteaseSearch(null);
      setNeteaseSearchType("song");
      setNeteaseSearchLoadingMore(false);
      setNeteaseAddingKey(null);
      setQqSearch(null);
      setQqSearchType("song");
      setQqSearchLoadingMore(false);
      setQqAddingKey(null);
      hgReqRef.current++;
      hgDetailTokensRef.current = {};
      hgFolderCacheRef.current = new Map();
      setHgInput("");
      setHgSearch(null);
      setHgLoading(false);
      setHgLoadingMore(false);
      setHgError(null);
      setHgLoadMoreError(null);
      setHgDetails({});
      setHgExpandedId(null);
      setHgSelections({});
      setHgAddingKey(null);
      setDuration("");
      setWatchFiles([]);
      setAudioFiles([]);
      setLyricFiles([]);
      setPending(false);
      setUploading(false);
      setProgress(0);
      setError(null);
    }
  }, [open, category, initialMode]);

  // Query Hongguo availability each time the dialog opens or enters 一起看.
  // A failed check keeps the tab hidden without affecting other tabs.
  useEffect(() => {
    if (!open || category !== "watch") {
      hongguoConfigReqRef.current++;
      setHongguoEnabled(false);
      return;
    }
    const reqId = ++hongguoConfigReqRef.current;
    api.hongguo
      .config()
      .then((res) => {
        if (reqId !== hongguoConfigReqRef.current) return;
        setHongguoEnabled(Boolean(res.enabled));
      })
      .catch(() => {
        if (reqId !== hongguoConfigReqRef.current) return;
        setHongguoEnabled(false);
      });
  }, [open, category]);

  useEffect(() => {
    if (mode === "hongguo" && (category !== "watch" || !hongguoEnabled)) {
      setMode("link");
    }
  }, [mode, category, hongguoEnabled]);

  const listenDirFull =
    category === "listen" &&
    listenRemaining !== undefined &&
    listenRemaining <= 0;

  function ensureListenSlot(): boolean {
    if (category === "listen" && listenRemaining !== undefined && listenRemaining < 1) {
      setError(t("room.files.capacityFull"));
      return false;
    }
    return true;
  }

  // ---- Media-link detection (hint only; parsing lives in dedicated tabs) ----
  const detectedLinkTarget: "bilibili" | "netease" | "qqmusic" | null =
    mode === "link"
      ? category === "watch" && looksLikeBilibili(url)
        ? "bilibili"
        : category === "listen" && looksLikeNetease(url)
          ? "netease"
          : category === "listen" && looksLikeQQMusic(url)
            ? "qqmusic"
            : null
      : null;

  // ---- Bilibili parse ----
  async function searchBilibili(
    query: string,
    type: BilibiliSearchType,
    page: number,
    append = false,
  ) {
    const q = query.trim();
    if (!q) {
      setBiliError(t("room.files.parse.empty"));
      return;
    }
    const reqId = ++biliReqRef.current;
    if (append) {
      setBiliSearchLoadingMore(true);
    } else {
      setBiliLoading(true);
      setBiliInfo(null);
      setBiliSelections({});
      setBiliSearch(null);
      setBiliSearchSelections({});
    }
    setBiliError(null);
    try {
      const res = await api.bilibili.search(q, type, page);
      if (reqId !== biliReqRef.current) return;
      setBiliSearch((prev) => ({
        query: q,
        type,
        page,
        items:
          append && prev
            ? [...prev.items, ...(res.items ?? [])]
            : (res.items ?? []),
        hasMore: Boolean(res.hasMore),
      }));
    } catch (err) {
      if (reqId !== biliReqRef.current) return;
      setBiliError(err instanceof ApiError ? err.message : t("common.error"));
      if (append && biliSearch) {
        setBiliSearch({ ...biliSearch });
      }
    } finally {
      if (reqId === biliReqRef.current) {
        setBiliLoading(false);
        setBiliSearchLoadingMore(false);
      }
    }
  }

  async function parseBilibili(raw?: string, keepSearch = false) {
    const input = (raw ?? biliInput).trim();
    if (!input) {
      setBiliLoading(false);
      setBiliError(t("room.files.parse.empty"));
      return;
    }
    if (!keepSearch && !isBilibiliParseInput(input)) {
      await searchBilibili(input, "all", 1, false);
      return;
    }
    const reqId = ++biliReqRef.current;
    if (!keepSearch) {
      setBiliSearch(null);
      setBiliSearchSelections({});
    }
    setBiliInfo(null);
    setBiliSelections({});
    setBiliError(null);
    setBiliLoading(true);
    try {
      const info = await api.bilibili.resolve(input);
      if (reqId !== biliReqRef.current) return;
      setBiliInfo(info);
      const { current } = bilibiliCandidatesFromResolve(info);
      const hint = pageHint(input);
      const def =
        current.find((c) => c.page === hint) ??
        current.find((c) => c.bvid === info.bvid) ??
        current[0];
      setBiliSelections(def ? { [def.key]: { selected: true } } : {});
    } catch (err) {
      if (reqId !== biliReqRef.current) return;
      setBiliError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      if (reqId === biliReqRef.current) setBiliLoading(false);
    }
  }

  function handleBiliInputChange(value: string) {
    setBiliInput(value);
    biliReqRef.current++;
    setBiliLoading(false);
    setBiliSearchLoadingMore(false);
    setBiliError(null);
    setBiliInfo(null);
    setBiliSelections({});
    setBiliSearch(null);
    setBiliSearchSelections({});
  }

  // ---- IPTV playlist ----
  useEffect(() => {
    const timer = window.setTimeout(() => setIptvQueryDebounced(iptvQuery.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [iptvQuery]);

  useEffect(() => {
    if (!open || category !== "watch" || mode !== "iptv" || !iptvLoadedUrl) return;
    const reqId = ++iptvReqRef.current;
    setIptvLoading(true);
    setIptvError(null);
    api.iptv
      .channels({
        url: iptvLoadedUrl,
        q: iptvQueryDebounced || undefined,
        group: iptvGroup || undefined,
        limit: IPTV_PAGE_SIZE,
        offset: 0,
      })
      .then((res) => {
        if (reqId !== iptvReqRef.current) return;
        setIptvItems(res.items ?? []);
        setIptvGroups(res.groups ?? []);
        setIptvTotal(res.total ?? 0);
      })
      .catch((err) => {
        if (reqId !== iptvReqRef.current) return;
        setIptvItems([]);
        setIptvTotal(0);
        setIptvError(err instanceof ApiError ? err.message : t("common.error"));
      })
      .finally(() => {
        if (reqId === iptvReqRef.current) setIptvLoading(false);
      });
  }, [open, category, mode, iptvLoadedUrl, iptvQueryDebounced, iptvGroup, iptvReload]);

  function loadIptvSource() {
    const next = iptvSource.trim() || IPTV_DEFAULT_URL;
    setIptvSource(next);
    setIptvLoadedUrl(next);
    setIptvReload((n) => n + 1);
  }

  function loadMoreIptv() {
    if (iptvLoading || iptvLoadingMore || iptvItems.length >= iptvTotal) return;
    const reqId = iptvReqRef.current;
    setIptvLoadingMore(true);
    api.iptv
      .channels({
        url: iptvLoadedUrl,
        q: iptvQueryDebounced || undefined,
        group: iptvGroup || undefined,
        limit: IPTV_PAGE_SIZE,
        offset: iptvItems.length,
      })
      .then((res) => {
        if (reqId !== iptvReqRef.current) return;
        setIptvItems((prev) => [...prev, ...(res.items ?? [])]);
        setIptvTotal(res.total ?? 0);
      })
      .catch((err) => {
        if (reqId !== iptvReqRef.current) return;
        setIptvError(err instanceof ApiError ? err.message : t("common.error"));
      })
      .finally(() => setIptvLoadingMore(false));
  }

  const selectedIptv = useMemo(
    () => Object.values(iptvSelected),
    [iptvSelected],
  );

  function toggleIptv(channel: IptvChannel) {
    setIptvSelected((prev) => {
      const next = { ...prev };
      if (next[channel.url]) delete next[channel.url];
      else next[channel.url] = channel;
      return next;
    });
  }

  async function handleIptvAdd() {
    if (selectedIptv.length === 0) {
      setError(t("iptv.noneSelected"));
      return;
    }
    setPending(true);
    setError(null);
    try {
      for (const channel of selectedIptv) {
        await api.rooms.createItem(code, {
          name: channel.name.slice(0, 80),
          url: channel.url,
          mediaType: "live",
          duration: 0,
          direct: iptvBatchMode === "direct",
          parentId,
        });
      }
      onCreated();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      setPending(false);
    }
  }

  // ---- QQ Music parse ----
  async function searchQQMusic(
    query: string,
    type: MusicSearchType,
    page: number,
    append = false,
  ) {
    const q = query.trim();
    if (!q) {
      setQqError(t("room.files.parse.empty"));
      return;
    }
    const reqId = ++qqReqRef.current;
    if (append) {
      setQqSearchLoadingMore(true);
    } else {
      setQqLoading(true);
      setQqInfo(null);
      setQqSelections({});
      setQqSearch(null);
    }
    setQqError(null);
    try {
      const res = await api.qqmusic.search(q, type, page);
      if (reqId !== qqReqRef.current) return;
      setQqSearch((prev) => ({
        query: q,
        type,
        page,
        items:
          append && prev
            ? [...prev.items, ...(res.items ?? [])]
            : (res.items ?? []),
        hasMore: Boolean(res.hasMore),
      }));
    } catch (err) {
      if (reqId !== qqReqRef.current) return;
      setQqError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      if (reqId === qqReqRef.current) {
        setQqLoading(false);
        setQqSearchLoadingMore(false);
      }
    }
  }

  async function parseQQMusic(raw?: string, keepSearch = false) {
    const input = (raw ?? qqInput).trim();
    if (!input) {
      setQqLoading(false);
      setQqError(t("room.files.parse.empty"));
      return;
    }
    if (!keepSearch && !isQqParseInput(input)) {
      await searchQQMusic(input, qqSearchType, 1, false);
      return;
    }
    const reqId = ++qqReqRef.current;
    if (!keepSearch) setQqSearch(null);
    setQqInfo(null);
    setQqSelections({});
    setQqError(null);
    setQqLoading(true);
    try {
      const info = await api.qqmusic.resolve(input);
      if (reqId !== qqReqRef.current) return;
      setQqInfo(info);
      const songs = info.songs ?? [];
      const first = songs[0];
      setQqSelections(
        first ? { [qqMusicSelectionKey(first.mid)]: { selected: true } } : {},
      );
    } catch (err) {
      if (reqId !== qqReqRef.current) return;
      setQqError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      if (reqId === qqReqRef.current) setQqLoading(false);
    }
  }

  function handleQqInputChange(value: string) {
    setQqInput(value);
    qqReqRef.current++;
    setQqLoading(false);
    setQqSearchLoadingMore(false);
    setQqError(null);
    setQqInfo(null);
    setQqSelections({});
    setQqSearch(null);
  }

  // ---- NetEase parse ----
  async function searchNetease(
    query: string,
    type: MusicSearchType,
    page: number,
    append = false,
  ) {
    const q = query.trim();
    if (!q) {
      setNeteaseError(t("room.files.parse.empty"));
      return;
    }
    const reqId = ++neteaseReqRef.current;
    setNeteaseSearchType(type);
    if (append) {
      setNeteaseSearchLoadingMore(true);
    } else {
      setNeteaseLoading(true);
      setNeteaseInfo(null);
      setNeteaseSelections({});
      setNeteaseSearch(null);
    }
    setNeteaseError(null);
    try {
      const res = await api.netease.search(q, type, page);
      if (reqId !== neteaseReqRef.current) return;
      setNeteaseSearch((prev) => ({
        query: q,
        type,
        page,
        items:
          append && prev
            ? [...prev.items, ...(res.items ?? [])]
            : (res.items ?? []),
        hasMore: Boolean(res.hasMore),
      }));
    } catch (err) {
      if (reqId !== neteaseReqRef.current) return;
      setNeteaseError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      if (reqId === neteaseReqRef.current) {
        setNeteaseLoading(false);
        setNeteaseSearchLoadingMore(false);
      }
    }
  }

  async function parseNetease(raw?: string, keepSearch = false) {
    const input = (raw ?? neteaseInput).trim();
    if (!input) {
      setNeteaseLoading(false);
      setNeteaseError(t("room.files.parse.empty"));
      return;
    }
    if (!keepSearch && !isNeteaseParseInput(input)) {
      await searchNetease(input, neteaseSearchType, 1, false);
      return;
    }
    const reqId = ++neteaseReqRef.current;
    if (!keepSearch) setNeteaseSearch(null);
    setNeteaseInfo(null);
    setNeteaseSelections({});
    setNeteaseError(null);
    setNeteaseLoading(true);
    try {
      const info = await api.netease.resolve(input, code);
      if (reqId !== neteaseReqRef.current) return;
      setNeteaseInfo(info);
      const songs = info.songs ?? [];
      const def = songs.find((s) => s.playable);
      setNeteaseSelections(def ? { [neteaseSelectionKey(def.id)]: { selected: true } } : {});
    } catch (err) {
      if (reqId !== neteaseReqRef.current) return;
      setNeteaseError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      if (reqId === neteaseReqRef.current) setNeteaseLoading(false);
    }
  }

  function handleNeteaseInputChange(value: string) {
    setNeteaseInput(value);
    neteaseReqRef.current++;
    setNeteaseLoading(false);
    setNeteaseSearchLoadingMore(false);
    setNeteaseError(null);
    setNeteaseInfo(null);
    setNeteaseSelections({});
    setNeteaseSearch(null);
  }

  function goToParse(target: "bilibili" | "netease" | "qqmusic") {
    const value = url.trim();
    setError(null);
    if (target === "bilibili") {
      setMode("bilibili");
      setBiliInput(value);
      void parseBilibili(value);
    } else if (target === "qqmusic") {
      setMode("qqmusic");
      setQqInput(value);
      void parseQQMusic(value);
    } else {
      setMode("netease");
      setNeteaseInput(value);
      void parseNetease(value);
    }
    setUrl("");
  }

  // ---- Bilibili selection / add ----
  const biliLists = useMemo(
    () =>
      biliInfo
        ? bilibiliCandidatesFromResolve(biliInfo)
        : { current: [] as BilibiliCandidate[], season: [] as BilibiliCandidate[] },
    [biliInfo],
  );
  const selectedBili = useMemo(() => {
    const map = new Map<string, BilibiliCandidate>();
    for (const c of [...biliLists.current, ...biliLists.season]) map.set(c.key, c);
    return [...map.values()].filter((c) => biliSelections[c.key]?.selected);
  }, [biliLists, biliSelections]);

  function toggleBili(key: string) {
    setBiliSelections((prev) => {
      const cur = prev[key];
      if (!cur) return { ...prev, [key]: { selected: true } };
      return { ...prev, [key]: { ...cur, selected: !cur.selected } };
    });
  }

  function toggleBiliAll(keys: string[], select: boolean) {
    setBiliSelections((prev) => {
      const next = { ...prev };
      for (const key of keys) {
        next[key] = { ...(prev[key] ?? {}), selected: select };
      }
      return next;
    });
  }

  function toggleBiliMode(key: string) {
    setBiliSelections((prev) => {
      const cur = prev[key];
      const effective = cur?.mode ?? biliBatchMode;
      const nextMode: LinkPlaybackMode = effective === "direct" ? "proxy" : "direct";
      return { ...prev, [key]: { selected: cur?.selected ?? false, mode: nextMode } };
    });
  }

  function changeBiliBatchMode(mode: LinkPlaybackMode) {
    setBiliBatchMode(mode);
    setBiliSelections((prev) => withoutModeOverrides(prev));
    setBiliSearchSelections((prev) => withoutModeOverrides(prev));
  }

  function changeNeteaseBatchMode(mode: LinkPlaybackMode) {
    setNeteaseBatchMode(mode);
    setNeteaseSelections((prev) => withoutModeOverrides(prev));
  }

  function changeQqBatchMode(mode: LinkPlaybackMode) {
    setQqBatchMode(mode);
    setQqSelections((prev) => withoutModeOverrides(prev));
  }

  function toggleBiliSearch(item: BilibiliSearchItem) {
    const key = biliSearchKey(item);
    setBiliSearchSelections((prev) => {
      const cur = prev[key];
      return { ...prev, [key]: { ...(cur ?? {}), selected: !cur?.selected } };
    });
  }

  function toggleBiliSearchMode(item: BilibiliSearchItem) {
    const key = biliSearchKey(item);
    setBiliSearchSelections((prev) => {
      const cur = prev[key];
      const effective = cur?.mode ?? biliBatchMode;
      return {
        ...prev,
        [key]: {
          selected: cur?.selected ?? false,
          mode: effective === "direct" ? "proxy" : "direct",
        },
      };
    });
  }

  async function addBilibiliSearchItem(
    item: BilibiliSearchItem,
    targetParent: string | null,
    mode: LinkPlaybackMode,
  ): Promise<RoomFile> {
    const direct = mode === "direct";
    if (item.kind === "live" && item.liveRoomId) {
      return api.rooms.createItem(code, {
        name: (item.title || "Bilibili 直播").slice(0, 80),
        url: `https://live.bilibili.com/${item.liveRoomId}`,
        mediaType: "live",
        duration: 0,
        direct,
        parentId: targetParent,
        source: "bilibili",
        liveRoomId: item.liveRoomId,
      });
    }
    if (item.kind !== "video" || !item.bvid) {
      throw new Error(t("search.error.add"));
    }
    const info = await api.bilibili.resolve(item.bvid);
    const page = info.pages?.[0];
    if (!page) throw new Error(t("search.error.add"));
    return api.rooms.createItem(code, {
      name: (item.title || info.title || "Bilibili").slice(0, 80),
      url: `https://www.bilibili.com/video/${info.bvid}`,
      mediaType: "vod",
      duration: info.duration > 0 ? info.duration : 0,
      direct,
      parentId: targetParent,
      source: "bilibili",
      bvid: info.bvid,
      cid: page.cid,
    });
  }

  async function handleBilibiliSearchAddPlay(item: BilibiliSearchItem) {
    if (biliAddingKey) return;
    if (!ensureListenSlot()) return;
    setBiliAddingKey(`bili:${biliSearchKey(item)}`);
    setPending(true);
    setError(null);
    try {
      const sel = biliSearchSelections[biliSearchKey(item)];
      const mode: LinkPlaybackMode = sel?.mode ?? biliBatchMode;
      const created = await addBilibiliSearchItem(item, parentId, mode);
      onCreated();
      if (onPlayCreated) await onPlayCreated(created);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("search.error.add"));
    } finally {
      setPending(false);
      setBiliAddingKey(null);
    }
  }

  async function handleBilibiliSearchAdd() {
    if (!biliSearch) return;
    const selected = biliSearch.items.filter(
      (item) => item.kind !== "bangumi" && biliSearchSelections[biliSearchKey(item)]?.selected,
    );
    if (selected.length === 0) {
      setError(t("bilibili.parse.noneSelected"));
      return;
    }
    setPending(true);
    setError(null);
    try {
      const multi = selected.length > 1;
      let targetParent = parentId;
      if (multi) {
        const folderName = (biliSearch.query || "B站搜索").slice(0, 80);
        const folder = await api.rooms.createFolder(code, {
          name: folderName,
          parentId,
          category: "watch",
        });
        targetParent = folder.id;
      }
      const width = Math.max(2, String(selected.length).length);
      for (let i = 0; i < selected.length; i++) {
        const item = selected[i];
        const sel = biliSearchSelections[biliSearchKey(item)];
        const mode: LinkPlaybackMode = sel?.mode ?? biliBatchMode;
        const created = await addBilibiliSearchItem(item, targetParent, mode);
        if (multi) {
          const base = created.name;
          const prefixed = `${String(i + 1).padStart(width, "0")} ${base}`.slice(0, 80);
          await api.rooms.renameFile(code, created.id, { name: prefixed });
        }
      }
      onCreated();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("search.error.add"));
    } finally {
      setPending(false);
    }
  }

  async function handleBilibiliAdd() {
    if (!biliInfo) {
      await handleBilibiliSearchAdd();
      return;
    }
    if (selectedBili.length === 0) {
      setError(t("bilibili.parse.noneSelected"));
      return;
    }
    setPending(true);
    setError(null);
    try {
      const multi = selectedBili.length > 1;
      let targetParent = parentId;
      if (multi) {
        const folderName = (biliInfo.season?.title || biliInfo.title || "Bilibili").slice(0, 80);
        const folder = await api.rooms.createFolder(code, {
          name: folderName,
          parentId,
          category: "watch",
        });
        targetParent = folder.id;
      }
      const width = Math.max(2, String(selectedBili.length).length);
      for (let i = 0; i < selectedBili.length; i++) {
        const c = selectedBili[i];
        const sel = biliSelections[c.key];
        const mode: LinkPlaybackMode = sel?.mode ?? biliBatchMode;
        const baseTitle = c.title || biliInfo.title || "Bilibili";
        const itemName = (
          multi ? `${String(i + 1).padStart(width, "0")} ${baseTitle}` : baseTitle
        ).slice(0, 80);
        if (c.isLive && c.liveRoomId) {
          await api.rooms.createItem(code, {
            name: itemName,
            url: `https://live.bilibili.com/${c.liveRoomId}`,
            mediaType: "live",
            duration: 0,
            direct: mode === "direct",
            parentId: targetParent,
            source: "bilibili",
            liveRoomId: c.liveRoomId,
          });
          continue;
        }
        const pageSuffix = c.page > 1 ? `?p=${c.page}` : "";
        await api.rooms.createItem(code, {
          name: itemName,
          url: `https://www.bilibili.com/video/${c.bvid}${pageSuffix}`,
          mediaType: "vod",
          duration: c.duration > 0 ? c.duration : 0,
          direct: mode === "direct",
          parentId: targetParent,
          source: "bilibili",
          bvid: c.bvid,
          cid: c.cid,
        });
      }
      onCreated();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      setPending(false);
    }
  }

  // ---- QQ Music selection / add ----
  const qqSongs = useMemo(() => qqInfo?.songs ?? [], [qqInfo]);
  const selectedQQ = useMemo(
    () =>
      qqSongs.filter(
        (s) => qqSelections[qqMusicSelectionKey(s.mid)]?.selected,
      ),
    [qqSongs, qqSelections],
  );

  function toggleQQMusic(key: string) {
    setQqSelections((prev) => {
      const cur = prev[key];
      const already = Boolean(cur?.selected);
      if (!already) {
        const count = Object.values(prev).filter((v) => v.selected).length;
        if (count >= MAX_QQ_PLAYLIST_SELECTION) return prev;
      }
      if (!cur) return { ...prev, [key]: { selected: true } };
      return { ...prev, [key]: { ...cur, selected: !already } };
    });
  }

  function toggleQQMusicAll(keys: string[], select: boolean) {
    setQqSelections((prev) => {
      const next = { ...prev };
      if (!select) {
        for (const key of keys) {
          next[key] = { ...(prev[key] ?? {}), selected: false };
        }
        return next;
      }
      let count = Object.values(prev).filter((v) => v.selected).length;
      for (const key of keys) {
        if (next[key]?.selected) continue;
        if (count >= MAX_QQ_PLAYLIST_SELECTION) break;
        next[key] = { ...(prev[key] ?? {}), selected: true };
        count++;
      }
      return next;
    });
  }

  function toggleQQMusicMode(key: string) {
    setQqSelections((prev) => {
      const cur = prev[key];
      const effective = cur?.mode ?? qqBatchMode;
      const nextMode: LinkPlaybackMode = effective === "direct" ? "proxy" : "direct";
      return { ...prev, [key]: { selected: cur?.selected ?? false, mode: nextMode } };
    });
  }

  async function addQqSearchSong(
    song: QqSong,
    targetParent: string | null,
  ): Promise<RoomFile> {
    const sel = qqSelections[qqMusicSelectionKey(song.mid)];
    const mode: LinkPlaybackMode = sel?.mode ?? qqBatchMode;
    const baseTitle = song.artists ? `${song.name} - ${song.artists}` : song.name;
    return api.rooms.createItem(code, {
      name: baseTitle.slice(0, 80),
      url: `https://y.qq.com/n/ryqq_v2/songDetail/${song.mid}`,
      mediaType: "audio",
      duration: song.duration > 0 ? song.duration : 0,
      direct: mode === "direct",
      parentId: targetParent,
      source: "qq",
      qqMid: song.mid,
      artist: song.artists || null,
      cover: song.cover || null,
    });
  }

  async function handleQqSearchAddPlay(song: QqSong) {
    if (qqAddingKey) return;
    if (!ensureListenSlot()) return;
    setQqAddingKey(`qq:${song.mid}`);
    setPending(true);
    setError(null);
    try {
      const created = await addQqSearchSong(song, parentId);
      onCreated();
      if (onPlayCreated) await onPlayCreated(created);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("search.error.add"));
    } finally {
      setPending(false);
      setQqAddingKey(null);
    }
  }

  async function handleQQMusicSearchAdd() {
    if (!qqSearch) return;
    if (!ensureListenSlot()) return;
    const selected = qqSearch.items
      .flatMap((item) => (item.kind === "song" && item.song ? [item.song] : []))
      .filter((song) => qqSelections[qqMusicSelectionKey(song.mid)]?.selected)
      .slice(0, MAX_QQ_PLAYLIST_SELECTION);
    if (selected.length === 0) {
      setError(t("qqmusic.parse.noneSelected"));
      return;
    }
    setPending(true);
    setError(null);
    try {
      const multi = selected.length > 1;
      let targetParent = parentId;
      if (multi) {
        const folderName = (qqSearch.query || "QQ 音乐搜索").slice(0, 80);
        const folder = await api.rooms.createFolder(code, {
          name: folderName,
          parentId,
          category: "listen",
        });
        targetParent = folder.id;
      }
      const width = Math.max(2, String(selected.length).length);
      for (let i = 0; i < selected.length; i++) {
        const created = await addQqSearchSong(selected[i], targetParent);
        if (multi) {
          await api.rooms.renameFile(code, created.id, {
            name: `${String(i + 1).padStart(width, "0")} ${created.name}`.slice(0, 80),
          });
        }
      }
      onCreated();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("search.error.add"));
    } finally {
      setPending(false);
    }
  }

  async function handleQQMusicAdd() {
    if (!qqInfo) {
      await handleQQMusicSearchAdd();
      return;
    }
    if (!ensureListenSlot()) return;
    if (selectedQQ.length === 0) {
      setError(t("qqmusic.parse.noneSelected"));
      return;
    }
    const toAdd = selectedQQ.slice(0, MAX_QQ_PLAYLIST_SELECTION);
    setPending(true);
    setError(null);
    try {
      const multi = toAdd.length > 1;
      let targetParent = parentId;
      if (multi) {
        const folderName = (qqInfo.name || "QQ 音乐歌单").slice(0, 80);
        const folder = await api.rooms.createFolder(code, {
          name: folderName,
          parentId,
          category: "listen",
        });
        targetParent = folder.id;
      }
      const width = Math.max(2, String(toAdd.length).length);
      for (let i = 0; i < toAdd.length; i++) {
        const song = toAdd[i];
        const sel = qqSelections[qqMusicSelectionKey(song.mid)];
        const mode: LinkPlaybackMode = sel?.mode ?? qqBatchMode;
        const baseTitle = song.artists ? `${song.name} - ${song.artists}` : song.name;
        const itemName = (
          multi ? `${String(i + 1).padStart(width, "0")} ${baseTitle}` : baseTitle
        ).slice(0, 80);
        await api.rooms.createItem(code, {
          name: itemName,
          url: `https://y.qq.com/n/ryqq_v2/songDetail/${song.mid}`,
          mediaType: "audio",
          duration: song.duration > 0 ? song.duration : 0,
          direct: mode === "direct",
          parentId: targetParent,
          source: "qq",
          qqMid: song.mid,
          artist: song.artists || null,
          cover: song.cover || null,
        });
      }
      onCreated();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      setPending(false);
    }
  }

  // ---- NetEase selection / add ----
  const neteaseSongs = useMemo(() => neteaseInfo?.songs ?? [], [neteaseInfo]);
  const selectedNetease = useMemo(
    () =>
      neteaseSongs.filter(
        (s) => s.playable && neteaseSelections[neteaseSelectionKey(s.id)]?.selected,
      ),
    [neteaseSongs, neteaseSelections],
  );

  function toggleNetease(key: string) {
    setNeteaseSelections((prev) => {
      const cur = prev[key];
      if (!cur) return { ...prev, [key]: { selected: true } };
      return { ...prev, [key]: { ...cur, selected: !cur.selected } };
    });
  }

  function toggleNeteaseAll(keys: string[], select: boolean) {
    setNeteaseSelections((prev) => {
      const next = { ...prev };
      for (const key of keys) {
        next[key] = { ...(prev[key] ?? {}), selected: select };
      }
      return next;
    });
  }

  function toggleNeteaseMode(key: string) {
    setNeteaseSelections((prev) => {
      const cur = prev[key];
      const effective = cur?.mode ?? neteaseBatchMode;
      const nextMode: LinkPlaybackMode = effective === "direct" ? "proxy" : "direct";
      return { ...prev, [key]: { selected: cur?.selected ?? false, mode: nextMode } };
    });
  }

  async function addNeteaseSearchSong(
    song: NeteaseSong,
    targetParent: string | null,
  ): Promise<RoomFile> {
    const sel = neteaseSelections[neteaseSelectionKey(song.id)];
    const mode: LinkPlaybackMode = sel?.mode ?? neteaseBatchMode;
    const baseTitle = song.artists ? `${song.name} - ${song.artists}` : song.name;
    return api.rooms.createItem(code, {
      name: baseTitle.slice(0, 80),
      url: `https://music.163.com/song?id=${song.id}`,
      mediaType: "audio",
      duration: song.duration > 0 ? song.duration : 0,
      direct: mode === "direct",
      parentId: targetParent,
      source: "netease",
      neteaseId: song.id,
      artist: song.artists || null,
      cover: song.cover || null,
    });
  }

  async function handleNeteaseSearchAddPlay(song: NeteaseSong) {
    if (neteaseAddingKey) return;
    if (!ensureListenSlot()) return;
    setNeteaseAddingKey(`netease:${song.id}`);
    setPending(true);
    setError(null);
    try {
      const created = await addNeteaseSearchSong(song, parentId);
      onCreated();
      if (onPlayCreated) await onPlayCreated(created);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("search.error.add"));
    } finally {
      setPending(false);
      setNeteaseAddingKey(null);
    }
  }

  async function handleNeteaseSearchAdd() {
    if (!neteaseSearch) return;
    if (!ensureListenSlot()) return;
    const selected = neteaseSearch.items
      .flatMap((item) => (item.kind === "song" && item.song ? [item.song] : []))
      .filter((song) => neteaseSelections[neteaseSelectionKey(song.id)]?.selected)
      .slice(0, MAX_LISTEN_DIRECTORY_ENTRIES);
    if (selected.length === 0) {
      setError(t("netease.parse.noneSelected"));
      return;
    }
    setPending(true);
    setError(null);
    try {
      const multi = selected.length > 1;
      let targetParent = parentId;
      if (multi) {
        const folderName = (neteaseSearch.query || "网易云搜索").slice(0, 80);
        const folder = await api.rooms.createFolder(code, {
          name: folderName,
          parentId,
          category: "listen",
        });
        targetParent = folder.id;
      }
      const width = Math.max(2, String(selected.length).length);
      for (let i = 0; i < selected.length; i++) {
        const created = await addNeteaseSearchSong(selected[i], targetParent);
        if (multi) {
          await api.rooms.renameFile(code, created.id, {
            name: `${String(i + 1).padStart(width, "0")} ${created.name}`.slice(0, 80),
          });
        }
      }
      onCreated();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("search.error.add"));
    } finally {
      setPending(false);
    }
  }

  async function handleNeteaseAdd() {
    if (!neteaseInfo) {
      await handleNeteaseSearchAdd();
      return;
    }
    if (selectedNetease.length === 0) {
      setError(t("netease.parse.noneSelected"));
      return;
    }
    if (!ensureListenSlot()) return;
    const neteaseToAdd = selectedNetease.slice(0, MAX_LISTEN_DIRECTORY_ENTRIES);
    setPending(true);
    setError(null);
    try {
      const multi = neteaseToAdd.length > 1;
      let targetParent = parentId;
      if (multi) {
        const folderName = (neteaseInfo.name || "网易云歌单").slice(0, 80);
        const folder = await api.rooms.createFolder(code, {
          name: folderName,
          parentId,
          category: "listen",
        });
        targetParent = folder.id;
      }
      const width = Math.max(2, String(neteaseToAdd.length).length);
      for (let i = 0; i < neteaseToAdd.length; i++) {
        const song = neteaseToAdd[i];
        const sel = neteaseSelections[neteaseSelectionKey(song.id)];
        const mode: LinkPlaybackMode = sel?.mode ?? neteaseBatchMode;
        const baseTitle = song.artists ? `${song.name} - ${song.artists}` : song.name;
        const itemName = (
          multi ? `${String(i + 1).padStart(width, "0")} ${baseTitle}` : baseTitle
        ).slice(0, 80);
        await api.rooms.createItem(code, {
          name: itemName,
          url: `https://music.163.com/song?id=${song.id}`,
          mediaType: "audio",
          duration: song.duration > 0 ? song.duration : 0,
          direct: mode === "direct",
          parentId: targetParent,
          source: "netease",
          neteaseId: song.id,
          artist: song.artists || null,
          cover: song.cover || null,
        });
      }
      onCreated();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      setPending(false);
    }
  }

  // ---- Hongguo short-drama search / add ----
  function isHongguoUrlInput(value: string): boolean {
    return /https?:\/\//i.test(value);
  }

  async function searchHongguo(query: string, page: number, append = false) {
    const q = query.trim();
    if (!append) {
      setHgError(null);
      setHgLoadMoreError(null);
    }
    if (!q) {
      setHgError(t("hongguo.parse.empty"));
      return;
    }
    if (isHongguoUrlInput(q)) {
      // Keyword search only; the panel shows the "no link parsing" hint.
      return;
    }
    if (Array.from(q).length > 80) {
      setHgError(t("hongguo.parse.tooLong"));
      return;
    }
    const reqId = ++hgReqRef.current;
    if (append) {
      setHgLoadMoreError(null);
      setHgLoadingMore(true);
    } else {
      setHgLoading(true);
      setHgSearch(null);
      setHgDetails({});
      setHgExpandedId(null);
      setHgSelections({});
      hgDetailTokensRef.current = {};
    }
    try {
      const res = await api.hongguo.search(q, page);
      if (reqId !== hgReqRef.current) return;
      setHgSearch((prev) => ({
        query: q,
        page,
        items:
          append && prev
            ? [...prev.items, ...(res.items ?? [])]
            : (res.items ?? []),
        hasMore: Boolean(res.hasMore),
      }));
    } catch (err) {
      if (reqId !== hgReqRef.current) return;
      const message = err instanceof ApiError ? err.message : t("common.error");
      if (append) {
        setHgLoadMoreError(message);
      } else {
        setHgError(message);
      }
    } finally {
      if (reqId === hgReqRef.current) {
        setHgLoading(false);
        setHgLoadingMore(false);
      }
    }
  }

  function handleHongguoInputChange(value: string) {
    setHgInput(value);
    hgReqRef.current++;
    setHgLoading(false);
    setHgLoadingMore(false);
    setHgError(null);
    setHgLoadMoreError(null);
    setHgSearch(null);
    setHgDetails({});
    setHgExpandedId(null);
    setHgSelections({});
    hgDetailTokensRef.current = {};
  }

  function handleHongguoSearch() {
    void searchHongguo(hgInput, 1, false);
  }

  async function loadHongguoEpisodes(dramaId: string) {
    const token = ++hgEpisodeSeqRef.current;
    hgDetailTokensRef.current[dramaId] = token;
    setHgDetails((prev) => ({
      ...prev,
      [dramaId]: { loading: true, error: null, data: prev[dramaId]?.data ?? null },
    }));
    try {
      const res = await api.hongguo.episodes(dramaId);
      if (hgDetailTokensRef.current[dramaId] !== token) return;
      setHgDetails((prev) => ({
        ...prev,
        [dramaId]: { loading: false, error: null, data: res },
      }));
    } catch (err) {
      if (hgDetailTokensRef.current[dramaId] !== token) return;
      setHgDetails((prev) => ({
        ...prev,
        [dramaId]: {
          loading: false,
          error: err instanceof ApiError ? err.message : t("common.error"),
          data: null,
        },
      }));
    }
  }

  function handleHongguoToggleDrama(drama: HongguoDrama) {
    if (hgExpandedId === drama.id) {
      setHgExpandedId(null);
      return;
    }
    setHgExpandedId(drama.id);
    // Successful results stay cached for this dialog session; a failed load
    // only retries when the inline retry button is clicked.
    if (!hgDetails[drama.id]) {
      void loadHongguoEpisodes(drama.id);
    }
  }

  function handleHongguoToggleEpisode(dramaId: string, episode: HongguoEpisode) {
    if (episode.locked) return;
    const key = hongguoEpisodeKey(dramaId, episode.id);
    setHgSelections((prev) => {
      const cur = prev[key];
      return { ...prev, [key]: { selected: !cur?.selected } };
    });
  }

  function handleHongguoToggleAllEpisodes(
    dramaId: string,
    episodes: HongguoEpisode[],
    select: boolean,
  ) {
    setHgSelections((prev) => {
      const next = { ...prev };
      for (const episode of episodes) {
        if (episode.locked) continue;
        next[hongguoEpisodeKey(dramaId, episode.id)] = { selected: select };
      }
      return next;
    });
  }

  /**
   * Ensure a watch folder named after the drama exists directly under the
   * dialog's current directory, reusing an existing folder when possible.
   * Folder ids are cached per drama for this dialog session.
   */
  async function ensureHongguoFolder(dramaId: string, title: string): Promise<string> {
    const cacheKey = hongguoFolderCacheKey(parentId, dramaId);
    const cached = hgFolderCacheRef.current.get(cacheKey);
    if (cached) return cached;
    const folderName = hongguoFolderName(title);
    const currentFolderId = currentHongguoFolderId(parentId, parentName, folderName);
    if (currentFolderId) {
      hgFolderCacheRef.current.set(cacheKey, currentFolderId);
      return currentFolderId;
    }
    const filesRes = await api.rooms.files(code);
    const existingId = findHongguoFolderId(filesRes.items ?? [], parentId, folderName);
    if (existingId) {
      hgFolderCacheRef.current.set(cacheKey, existingId);
      return existingId;
    }
    const folder = await api.rooms.createFolder(code, {
      name: folderName,
      parentId,
      category: "watch",
    });
    hgFolderCacheRef.current.set(cacheKey, folder.id);
    onCreated();
    return folder.id;
  }

  async function createHongguoItem(
    title: string,
    dramaId: string,
    episode: HongguoEpisode,
    targetParentId: string,
  ): Promise<RoomFile> {
    return api.rooms.createItem(code, {
      name: hongguoItemName(title, episode.number),
      url: hongguoPageUrl(dramaId, episode.id),
      mediaType: "vod",
      duration: episode.duration > 0 ? episode.duration : 0,
      direct: false,
      parentId: targetParentId,
      source: "hongguo",
      hongguoDramaId: dramaId,
      hongguoEpisodeId: episode.id,
    });
  }

  async function handleHongguoAddPlay(dramaId: string, episode: HongguoEpisode) {
    if (hgAddingKey || episode.locked) return;
    const detail = hgDetails[dramaId];
    const drama = hgSearch?.items.find((item) => item.id === dramaId);
    if (!detail?.data && !drama) return;
    const title = detail?.data?.title || drama?.title || "";
    setHgAddingKey(`hongguo:${hongguoEpisodeKey(dramaId, episode.id)}`);
    setPending(true);
    setError(null);
    try {
      const folderId = await ensureHongguoFolder(dramaId, title);
      const created = await createHongguoItem(title, dramaId, episode, folderId);
      onCreated();
      if (onPlayCreated) await onPlayCreated(created);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("search.error.add"));
    } finally {
      setPending(false);
      setHgAddingKey(null);
    }
  }

  async function handleHongguoAdd() {
    if (!hgSearch || hgSelectedEpisodes.length === 0) {
      setError(t("hongguo.parse.noneSelected"));
      return;
    }
    const toAdd = hgSelectedEpisodes;
    setPending(true);
    setError(null);
    let createdCount = 0;
    const succeededKeys: string[] = [];
    const failedReasons: string[] = [];
    for (const item of toAdd) {
      try {
        const folderId = await ensureHongguoFolder(item.drama.id, item.title);
        await createHongguoItem(item.title, item.drama.id, item.episode, folderId);
        createdCount += 1;
        succeededKeys.push(hongguoEpisodeKey(item.drama.id, item.episode.id));
      } catch (err) {
        failedReasons.push(err instanceof ApiError ? err.message : t("search.error.add"));
      }
    }
    try {
      if (createdCount > 0) {
        onCreated();
        // Drop succeeded entries so retrying only retries the failed ones.
        setHgSelections((prev) => {
          const next = { ...prev };
          for (const key of succeededKeys) delete next[key];
          return next;
        });
      }
      if (failedReasons.length === 0) {
        onOpenChange(false);
      } else {
        setError(
          t("hongguo.parse.addPartialFailed", {
            success: createdCount,
            failed: failedReasons.length,
            reason: failedReasons[0],
          }),
        );
      }
    } finally {
      setPending(false);
    }
  }

  // ---- Cloud storage add ----
  async function handleCloudAdd() {
    if (!cloudSelection || cloudSelection.files.length === 0) {
      setError(t("cloud.picker.noneSelected"));
      return;
    }
    if (!ensureListenSlot()) return;
    const cloudFilesToAdd =
      category === "listen" && cloudSelection.kind === "files"
        ? clampToListenCapacity(cloudSelection.files, listenRemaining)
        : cloudSelection.files;
    if (cloudFilesToAdd.length === 0) {
      setError(t("room.files.capacityFull"));
      return;
    }
    setPending(true);
    setError(null);
    let created = false;
    try {
      let targetParent = parentId;
      if (cloudSelection.kind === "folder") {
        const folderName = (cloudSelection.folderName || "云存储").slice(0, 80);
        const folder = await api.rooms.createFolder(code, {
          name: folderName,
          parentId,
          category,
        });
        targetParent = folder.id;
        created = true;
      }
      for (const file of cloudFilesToAdd.slice(0, MAX_CLOUD_PICKER_FILES)) {
        await api.rooms.createItem(code, {
          name: file.name.slice(0, 80),
          url: "",
          mediaType: file.mediaType,
          duration: file.duration ?? 0,
          direct: file.direct,
          parentId: targetParent,
          source: "storage",
          storageId: cloudSelection.storageId,
          remotePath: file.remotePath,
          artist: file.artist || null,
          album: file.album || null,
          cover: null,
        });
        created = true;
      }
      onCreated();
      onOpenChange(false);
    } catch (err) {
      if (created) onCreated();
      setError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      setPending(false);
    }
  }

  // ---- Upload file pickers ----
  function handleWatchFile(e: ChangeEvent<HTMLInputElement>) {
    const next = Array.from(e.target.files ?? []);
    if (next.length > 0) {
      setWatchFiles(next);
      if (next.length === 1) {
        if (!name.trim()) setName(stripExt(next[0].name).slice(0, 80));
      } else {
        setName("");
      }
    }
    e.target.value = "";
  }

  function handleAudioFile(e: ChangeEvent<HTMLInputElement>) {
    const next = Array.from(e.target.files ?? []);
    if (next.length > 0) {
      setAudioFiles(next);
      if (next.length === 1) {
        if (!name.trim()) setName(stripExt(next[0].name).slice(0, 80));
      } else {
        // Multiple files each keep their own filename as the item name.
        setName("");
      }
    }
    e.target.value = "";
  }

  function handleLyricFile(e: ChangeEvent<HTMLInputElement>) {
    const next = Array.from(e.target.files ?? []);
    if (next.length > 0) {
      setLyricFiles(next);
      if (next.length === 1) {
        if (!name.trim()) setName(stripExt(next[0].name).slice(0, 80));
      } else {
        setName("");
      }
    }
    e.target.value = "";
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (pending || uploading) return;
    setError(null);
    if (!ensureListenSlot()) return;

    if (mode === "bilibili") {
      await handleBilibiliAdd();
      return;
    }
    if (mode === "netease") {
      await handleNeteaseAdd();
      return;
    }
    if (mode === "cloud") {
      await handleCloudAdd();
      return;
    }
    if (mode === "iptv") {
      await handleIptvAdd();
      return;
    }
    if (mode === "qqmusic") {
      await handleQQMusicAdd();
      return;
    }
    if (mode === "hongguo") {
      await handleHongguoAdd();
      return;
    }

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
      const displayName = name.trim();
      const mediaUrl = url.trim();
      if (!displayName) {
        setError(t("room.files.error.nameRequired"));
        return;
      }
      if (!mediaUrl) {
        setError(t("room.files.error.urlRequired"));
        return;
      }
      setPending(true);
      try {
        const dur = Number(duration);
        if (category === "watch") {
          await api.rooms.createItem(code, {
            name: displayName,
            url: mediaUrl,
            mediaType: linkType === "live" ? "live" : "vod",
            duration:
              linkType === "live" || !Number.isFinite(dur) || dur <= 0 ? 0 : dur,
            direct: linkDirect,
            parentId,
          });
        } else {
          await api.rooms.createItem(code, {
            name: displayName,
            url: mediaUrl,
            mediaType: "audio",
            duration: !Number.isFinite(dur) || dur <= 0 ? 0 : dur,
            direct: linkDirect,
            parentId,
          });
        }
        onCreated();
        onOpenChange(false);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : t("common.error"));
      } finally {
        setPending(false);
      }
      return;
    }

    // Upload mode: relay local file(s) first, then register them in the library.
    if (category === "watch") {
      if (watchFiles.length === 0) {
        setError(t("room.files.error.fileRequired"));
        return;
      }
      const singleName = name.trim();
      setPending(true);
      setUploading(true);
      setProgress(0);
      let created = 0;
      try {
        for (const watch of watchFiles) {
          setProgress(0);
          const relay = await api.rooms.uploadRelay(code, watch, setProgress);
          const durationSec = await readMediaDuration(relay.url, "video");
          const itemName = (
            watchFiles.length === 1
              ? singleName || stripExt(watch.name)
              : stripExt(watch.name)
          ) || "未命名";
          await api.rooms.createItem(code, {
            name: itemName.slice(0, 80),
            url: relay.url,
            mediaType: "vod",
            duration: durationSec > 0 ? durationSec : 0,
            parentId,
          });
          created += 1;
        }
        onCreated();
        onOpenChange(false);
      } catch (err) {
        if (created > 0) onCreated();
        setError(err instanceof ApiError ? err.message : t("common.error"));
      } finally {
        setUploading(false);
        setPending(false);
      }
      return;
    }

    if (audioFiles.length === 0 && lyricFiles.length === 0) {
      setError(t("room.files.add.noUpload"));
      return;
    }
    const singleName = name.trim();
    const uploadAudio =
      category === "listen"
        ? clampToListenCapacity(audioFiles, listenRemaining)
        : audioFiles;
    const lyricSlots =
      category === "listen" && listenRemaining !== undefined
        ? Math.max(0, listenRemaining - uploadAudio.length)
        : undefined;
    const uploadLyrics =
      category === "listen"
        ? clampToListenCapacity(lyricFiles, lyricSlots)
        : lyricFiles;
    if (uploadAudio.length === 0 && uploadLyrics.length === 0) {
      setError(t("room.files.capacityFull"));
      return;
    }
    const displayName = (
      singleName ||
      (uploadAudio.length > 0
        ? stripExt(uploadAudio[0].name)
        : stripExt(uploadLyrics[0]?.name ?? ""))
    ).slice(0, 80);
    setPending(true);
    setUploading(true);
    setProgress(0);
    let created = 0;
    try {
      for (const audio of uploadAudio) {
        setProgress(0);
        const audioRelay = await api.rooms.uploadRelay(code, audio, setProgress);
        const durationSec = await readMediaDuration(audioRelay.url, "audio");
        const fallbackName = stripExt(audio.name);
        const itemName = (
          uploadAudio.length === 1 ? singleName || fallbackName : fallbackName
        ) || "未命名";
        await api.rooms.createItem(code, {
          name: itemName.slice(0, 80),
          url: audioRelay.url,
          mediaType: "audio",
          duration: durationSec > 0 ? durationSec : 0,
          parentId,
        });
        created += 1;
      }
      for (const lyric of uploadLyrics) {
        setProgress(0);
        const lyricRelay = await api.rooms.uploadRelay(code, lyric, setProgress);
        const sharedName = uploadAudio.length <= 1 && uploadLyrics.length === 1;
        const itemName = (
          sharedName
            ? displayName || stripExt(lyric.name)
            : stripExt(lyric.name)
        ) || "未命名";
        await api.rooms.createItem(code, {
          name: itemName.slice(0, 80),
          url: lyricRelay.url,
          mediaType: "lyric",
          duration: 0,
          parentId,
        });
        created += 1;
      }
      onCreated();
      onOpenChange(false);
    } catch (err) {
      if (created > 0) onCreated();
      setError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      setUploading(false);
      setPending(false);
    }
  }

  const busy = pending || uploading;
  const modeTabs: [AddMode, MessageKey, LucideIcon][] =
    category === "watch"
      ? [
          ["link", "room.files.add.mode.link", Link2],
          ["upload", "room.files.add.mode.uploadVideo", Upload],
          ["bilibili", "room.files.add.mode.bilibili", Tv],
          ...(hongguoEnabled
            ? ([
                ["hongguo", "room.files.add.mode.hongguo", Film],
              ] as [AddMode, MessageKey, LucideIcon][])
            : []),
          ["iptv", "room.files.add.mode.iptv", Globe],
          ["cloud", "room.files.add.mode.cloud", Cloud],
        ]
      : [
          ["link", "room.files.add.mode.link", Link2],
          ["upload", "room.files.add.mode.uploadAudio", Upload],
          ["netease", "room.files.add.mode.netease", Music2],
          ["qqmusic", "room.files.add.mode.qqmusic", Disc3],
          ["cloud", "room.files.add.mode.cloud", Cloud],
        ];

  let submitLabel = t("room.files.add.submit.link");
  let submitDisabled = busy || listenDirFull;
  if (mode === "folder") {
    submitLabel = t("room.files.add.submit.folder");
  } else if (mode === "upload") {
    submitLabel = t("room.files.add.submit.upload");
  } else if (mode === "bilibili") {
    const count = biliInfo
      ? selectedBili.length
      : (biliSearch?.items ?? []).filter(
          (item) =>
            item.kind !== "bangumi" && biliSearchSelections[biliSearchKey(item)]?.selected,
        ).length;
    submitLabel = t("bilibili.parse.addSelected", { count });
    submitDisabled = busy || biliLoading || count === 0 || (!biliInfo && !biliSearch);
  } else if (mode === "netease") {
    const searchCount = (neteaseSearch?.items ?? []).filter(
      (item) =>
        item.kind === "song" &&
        item.song &&
        neteaseSelections[neteaseSelectionKey(item.song.id)]?.selected,
    ).length;
    const count = neteaseInfo ? selectedNetease.length : searchCount;
    submitLabel = t("netease.parse.addSelected", { count });
    submitDisabled = busy || neteaseLoading || count === 0 || (!neteaseInfo && !neteaseSearch);
  } else if (mode === "iptv") {
    submitLabel = t("iptv.addSelected", { count: selectedIptv.length });
    submitDisabled = busy || iptvLoading || selectedIptv.length === 0;
  } else if (mode === "qqmusic") {
    const searchCount = (qqSearch?.items ?? []).filter(
      (item) =>
        item.kind === "song" &&
        item.song &&
        qqSelections[qqMusicSelectionKey(item.song.mid)]?.selected,
    ).length;
    if (!qqInfo && qqSearch) {
      submitLabel = t("qqmusic.parse.addSelected", { count: searchCount });
      submitDisabled = busy || qqLoading || searchCount === 0;
    } else {
      submitLabel =
        qqInfo?.kind === "playlist"
          ? t("qqmusic.parse.addSelected", { count: selectedQQ.length })
          : t("qqmusic.parse.add");
      submitDisabled = busy || qqLoading || !qqInfo || selectedQQ.length === 0;
    }
  } else if (mode === "hongguo") {
    const count = hgSelectedEpisodes.length;
    submitLabel = t("hongguo.parse.addSelected", { count });
    submitDisabled = busy || hgLoading || count === 0;
  } else if (mode === "cloud") {
    const count = cloudSelection?.files.length ?? 0;
    submitLabel =
      cloudSelection?.kind === "folder"
        ? t("cloud.picker.importFolderCount", { count })
        : t("cloud.picker.addSelected", { count });
    submitDisabled = busy || count === 0;
  } else if (mode === "link" && detectedLinkTarget) {
    submitDisabled = true;
  }
  // A full music directory blocks every add mode, including tabs that
  // otherwise manage their own disabled state.
  submitDisabled = submitDisabled || listenDirFull;

  const multiUpload =
    mode === "upload" &&
    (category === "watch"
      ? watchFiles.length > 1
      : audioFiles.length > 1 || lyricFiles.length > 1);

  const biliSearchSelectedCount = (biliSearch?.items ?? []).filter(
    (item) =>
      item.kind !== "bangumi" && biliSearchSelections[biliSearchKey(item)]?.selected,
  ).length;
  const neteaseSearchSelectedCount = (neteaseSearch?.items ?? []).filter(
    (item) =>
      item.kind === "song" &&
      item.song &&
      neteaseSelections[neteaseSelectionKey(item.song.id)]?.selected,
  ).length;
  const qqSearchSelectedCount = (qqSearch?.items ?? []).filter(
    (item) =>
      item.kind === "song" &&
      item.song &&
      qqSelections[qqMusicSelectionKey(item.song.mid)]?.selected,
  ).length;
  const showSelectedCount =
    (mode === "bilibili" && (biliInfo || biliSearch)) ||
    (mode === "netease" && (neteaseInfo || neteaseSearch)) ||
    (mode === "qqmusic" && (qqInfo?.kind === "playlist" || (!qqInfo && qqSearch))) ||
    (mode === "hongguo" && Boolean(hgSearch)) ||
    (mode === "cloud" && Boolean(cloudSelection)) ||
    mode === "iptv";
  const selectedCount =
    mode === "bilibili"
      ? (biliInfo ? selectedBili.length : biliSearchSelectedCount)
      : mode === "iptv"
        ? selectedIptv.length
        : mode === "qqmusic"
          ? (qqInfo ? selectedQQ.length : qqSearchSelectedCount)
          : mode === "hongguo"
            ? hgSelectedEpisodes.length
            : mode === "cloud"
              ? (cloudSelection?.files.length ?? 0)
              : (neteaseInfo ? selectedNetease.length : neteaseSearchSelectedCount);

  // Pending selection that will land directly in the current music
  // directory (rather than inside a new subfolder) can exceed its capacity.
  const pendingListenAddCount =
    category === "listen"
      ? mode === "upload"
        ? audioFiles.length + lyricFiles.length
        : mode === "cloud" && cloudSelection?.kind === "files"
          ? cloudSelection.files.length
          : 0
      : 0;
  const listenCapacityExceeded =
    listenRemaining !== undefined && pendingListenAddCount > listenRemaining;

  const typeOptions: [LinkMediaType, MessageKey][] =
    category === "watch"
      ? [
          ["vod", "room.files.add.type.vod"],
          ["live", "room.files.add.type.live"],
        ]
      : [["audio", "room.files.add.type.audio"]];

  const cloudMode = mode === "cloud";

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="stf-overlay fixed inset-0 z-50 bg-black/55" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex h-[86dvh] max-h-[880px] w-[90vw] max-w-5xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden acrylic rounded-2xl focus:outline-none max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:h-[88dvh] max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:rounded-t-xl">
          {/* Fixed header */}
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-white/8 px-6 pb-4 pt-6">
            <div className="min-w-0">
              <Dialog.Title className="text-xl font-bold tracking-tight">
                {t("room.files.add.title")}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {t("room.files.add.desc")}
              </Dialog.Description>
              <p className="mt-2 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="shrink-0">{t("room.files.add.location")}</span>
                <span className="truncate font-semibold text-foreground">
                  {parentName || t("room.files.root")}
                </span>
                <span className="shrink-0 font-semibold text-primary">
                  {t(categoryLabelKey(category))}
                </span>
              </p>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label={t("common.close")} className="shrink-0">
                <X className="h-4 w-4" />
              </Button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col" noValidate>
            {/* Scrollable body */}
            <div
              className={cn(
                "flex min-h-0 flex-1 flex-col gap-4 px-6 py-4",
                cloudMode ? "overflow-hidden" : "overflow-y-auto",
              )}
            >
              {category === "listen" && listenRemaining !== undefined && (
                <p
                  data-stf-listen-capacity
                  role={listenDirFull ? "alert" : undefined}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-[11px] leading-relaxed",
                    listenDirFull
                      ? "border-destructive/35 bg-destructive/10 font-medium text-danger-ink"
                      : "border-primary/25 bg-primary/[0.06] text-muted-foreground",
                  )}
                >
                  {listenDirFull
                    ? t("room.files.capacityFull")
                    : t("room.files.capacityRemaining", {
                        remaining: listenRemaining,
                        max: MAX_LISTEN_DIRECTORY_ENTRIES,
                      })}
                  {listenCapacityExceeded && !listenDirFull && (
                    <span
                      data-stf-listen-truncated
                      className="mt-1 block font-medium text-honey"
                    >
                      {t("room.files.capacityTruncated", {
                        selected: pendingListenAddCount,
                        remaining: listenRemaining ?? 0,
                      })}
                    </span>
                  )}
                </p>
              )}
              {initialMode !== "folder" && (
                <div className="flex flex-wrap items-center gap-2">
                  {modeTabs.map(([value, key, Icon]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={mode === value}
                      disabled={busy}
                      onClick={() => {
                        setMode(value);
                        if (value === "cloud") setCloudSelection(null);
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
              )}

              {mode !== "bilibili" && mode !== "netease" && mode !== "iptv" && mode !== "qqmusic" && mode !== "hongguo" && mode !== "cloud" && !multiUpload && (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="file-add-name">
                    {mode === "folder"
                      ? t("room.files.field.folderName")
                      : t("room.files.field.name")}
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
                        onClick={() => goToParse(detectedLinkTarget)}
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
                          const active = (value === "direct") === linkDirect;
                          return (
                            <button
                              key={value}
                              type="button"
                              aria-pressed={active}
                              disabled={busy}
                              onClick={() => setLinkDirect(value === "direct")}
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
                      linkDirect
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
              )}

              {mode === "upload" && (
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
                        onChange={handleWatchFile}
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
                            onChange={handleAudioFile}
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
                            onChange={handleLyricFile}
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
              )}

              {mode === "bilibili" && (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="file-add-url">{t("bilibili.parse.inputLabel")}</Label>
                    <div className="flex items-center gap-2">
                      <Input
                        id="file-add-url"
                        value={biliInput}
                        onChange={(e) => handleBiliInputChange(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void parseBilibili();
                          }
                        }}
                        placeholder={t("bilibili.parse.placeholder")}
                        inputMode="url"
                        maxLength={2048}
                        className="flex-1"
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        className="shrink-0"
                        disabled={busy || biliLoading}
                        onClick={() => void parseBilibili()}
                      >
                        {biliLoading ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Search className="h-4 w-4" />
                        )}
                        {t("bilibili.parse.button")}
                      </Button>
                    </div>
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      {t("bilibili.parse.hint")}
                    </p>
                  </div>
                  {compatibilityWarning(biliInput) && (
                    <p data-stf-compat-warning className="flex items-start gap-1.5 rounded-lg border border-honey/30 bg-honey/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-honey">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{t("media.compat.warning")}；{t("media.compat.hint")}</span>
                        </p>
                  )}
                  {biliInfo ? (
                    <>
                      {biliSearch && (
                        <div className="flex justify-start">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1.5"
                            onClick={() => {
                              setBiliInfo(null);
                              setBiliSelections({});
                              setBiliError(null);
                              setBiliInput(biliSearch.query);
                            }}
                          >
                            {t("search.backToResults")}
                          </Button>
                        </div>
                      )}
                      <BilibiliParsePanel
                        info={biliInfo}
                        loading={biliLoading}
                        error={biliError}
                        batchMode={biliBatchMode}
                        onBatchModeChange={changeBiliBatchMode}
                        selections={biliSelections}
                        current={biliLists.current}
                        season={biliLists.season}
                        onToggle={toggleBili}
                        onToggleAll={toggleBiliAll}
                        onToggleMode={toggleBiliMode}
                        onRetry={() => void parseBilibili()}
                      />
                    </>
                  ) : biliSearch ? (
                    <BilibiliSearchPanel
                      query={biliSearch.query}
                      type={biliSearch.type}
                      items={biliSearch.items}
                      hasMore={biliSearch.hasMore}
                      loading={biliLoading}
                      loadingMore={biliSearchLoadingMore}
                      error={biliError}
                      selected={biliSearchSelections}
                      batchMode={biliBatchMode}
                      addingKey={biliAddingKey}
                      onTypeChange={(next) =>
                        void searchBilibili(biliSearch.query, next, 1, false)
                      }
                      onBatchModeChange={changeBiliBatchMode}
                      onToggle={toggleBiliSearch}
                      onToggleMode={toggleBiliSearchMode}
                      onAddPlay={(item) => void handleBilibiliSearchAddPlay(item)}
                      onOpenBangumi={(item) => {
                        if (!item.seasonId) return;
                        setBiliInput(`ss${item.seasonId}`);
                        void parseBilibili(`ss${item.seasonId}`, true);
                      }}
                      onLoadMore={() => {
                        if (!biliSearchLoadingMore) {
                          void searchBilibili(
                            biliSearch.query,
                            biliSearch.type,
                            biliSearch.page + 1,
                            true,
                          );
                        }
                      }}
                      onRetry={() => void parseBilibili()}
                    />
                  ) : (
                    <BilibiliParsePanel
                      info={null}
                      loading={biliLoading}
                      error={biliError}
                      batchMode={biliBatchMode}
                      onBatchModeChange={changeBiliBatchMode}
                      selections={biliSelections}
                      current={[]}
                      season={[]}
                      onToggle={toggleBili}
                      onToggleAll={toggleBiliAll}
                      onToggleMode={toggleBiliMode}
                      onRetry={() => void parseBilibili()}
                    />
                  )}
                </div>
              )}

              {mode === "hongguo" && (
                <HongguoSearchPanel
                  input={hgInput}
                  query={hgSearch?.query ?? ""}
                  urlUnsupported={isHongguoUrlInput(hgInput)}
                  items={hgSearch?.items ?? []}
                  hasMore={Boolean(hgSearch?.hasMore) && (hgSearch?.page ?? 0) < 50}
                  loading={hgLoading}
                  loadingMore={hgLoadingMore}
                  error={hgError}
                  loadMoreError={hgLoadMoreError}
                  busy={busy}
                  details={hgDetails}
                  expandedDramaId={hgExpandedId}
                  selections={hgSelections}
                  addingKey={hgAddingKey}
                  onInputChange={handleHongguoInputChange}
                  onSearch={handleHongguoSearch}
                  onToggleDrama={handleHongguoToggleDrama}
                  onRetryEpisodes={(dramaId) => void loadHongguoEpisodes(dramaId)}
                  onToggleEpisode={handleHongguoToggleEpisode}
                  onToggleAllEpisodes={handleHongguoToggleAllEpisodes}
                  onAddPlay={(dramaId, episode) =>
                    void handleHongguoAddPlay(dramaId, episode)
                  }
                  onLoadMore={() => {
                    if (!hgLoadingMore && hgSearch && hgSearch.page < 50) {
                      void searchHongguo(hgSearch.query, hgSearch.page + 1, true);
                    }
                  }}
                  onRetryLoadMore={() => {
                    if (!hgLoadingMore && hgSearch && hgSearch.page < 50) {
                      void searchHongguo(hgSearch.query, hgSearch.page + 1, true);
                    }
                  }}
                  onRetry={() => {
                    const q = hgSearch?.query ?? hgInput;
                    if (q.trim()) void searchHongguo(q, 1, false);
                    else handleHongguoSearch();
                  }}
                />
              )}

              {mode === "iptv" && (
                <div className="flex flex-col gap-3" data-stf-iptv-panel>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="iptv-playlist-url">{t("iptv.sourceLabel")}</Label>
                    <div className="flex items-center gap-2">
                      <Input
                        id="iptv-playlist-url"
                        value={iptvSource}
                        onChange={(e) => setIptvSource(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            loadIptvSource();
                          }
                        }}
                        placeholder={IPTV_DEFAULT_URL}
                        inputMode="url"
                        maxLength={2048}
                        className="flex-1 text-xs"
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        className="shrink-0"
                        disabled={busy || iptvLoading}
                        onClick={loadIptvSource}
                      >
                        {iptvLoading ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Globe className="h-4 w-4" />
                        )}
                        {t("iptv.load")}
                      </Button>
                    </div>
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      {t("iptv.hint")}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={iptvQuery}
                      onChange={(e) => setIptvQuery(e.target.value)}
                      placeholder={t("iptv.search")}
                      className="h-9 min-w-[160px] flex-1 text-[13px]"
                    />
                    <select
                      value={iptvGroup}
                      onChange={(e) => setIptvGroup(e.target.value)}
                      aria-label={t("iptv.groupLabel")}
                      className="h-9 max-w-[180px] cursor-pointer rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-[13px] text-foreground outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
                    >
                      <option value="">{t("iptv.allGroups")}</option>
                      {iptvGroups.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      {t("iptv.batchMode")}
                    </span>
                    {(
                      [
                        ["proxy", "room.files.linkMode.proxy"],
                        ["direct", "room.files.linkMode.direct"],
                      ] as const
                    ).map(([value, key]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={iptvBatchMode === value}
                        onClick={() => setIptvBatchMode(value)}
                        className={cn(
                          "h-7 cursor-pointer rounded-lg border px-2.5 text-[11px] font-semibold transition-colors",
                          iptvBatchMode === value
                            ? "border-primary/60 bg-primary/20 text-primary"
                            : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
                        )}
                      >
                        {t(key)}
                      </button>
                    ))}
                  </div>

                  {iptvLoading ? (
                    <div className="flex items-center justify-center gap-2 rounded-xl border border-white/8 bg-white/[0.02] px-4 py-6 text-xs text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin text-primary" />
                      {t("iptv.loading")}
                    </div>
                  ) : iptvError ? (
                    <div className="flex flex-col items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-5 text-center">
                      <p className="text-xs font-medium text-danger-ink">{iptvError}</p>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={loadIptvSource}
                      >
                        {t("iptv.retry")}
                      </Button>
                    </div>
                  ) : iptvItems.length === 0 ? (
                    <p className="rounded-xl border border-white/8 bg-white/[0.02] px-4 py-5 text-center text-xs text-muted-foreground">
                      {t("iptv.empty")}
                    </p>
                  ) : (
                    <>
                      <div
                        className="max-h-[min(46vh,480px)] overflow-y-auto rounded-xl border border-white/8 bg-white/[0.02]"
                        data-stf-iptv-list
                      >
                        {iptvItems.map((channel, idx) => (
                          <label
                            key={`${channel.url}-${idx}`}
                            data-stf-iptv-row="true"
                            className="flex cursor-pointer items-center gap-2 border-b border-white/5 px-3 py-2 last:border-b-0"
                          >
                            <input
                              type="checkbox"
                              checked={Boolean(iptvSelected[channel.url])}
                              onChange={() => toggleIptv(channel)}
                              className="h-4 w-4 shrink-0 accent-primary"
                            />
                            <span
                              className="min-w-0 flex-1 truncate text-[13px] text-foreground"
                              title={channel.name}
                            >
                              {channel.name}
                            </span>
                            {channel.group && (
                              <span className="shrink-0 rounded bg-white/[0.06] px-1 py-px text-[9px] text-muted-foreground">
                                {channel.group}
                              </span>
                            )}
                          </label>
                        ))}
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span className="tabular">
                          {t("iptv.count", { shown: iptvItems.length, total: iptvTotal })}
                        </span>
                        {iptvItems.length < iptvTotal && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7"
                            disabled={iptvLoadingMore}
                            onClick={loadMoreIptv}
                          >
                            {iptvLoadingMore && (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            )}
                            {t("iptv.loadMore")}
                          </Button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              {mode === "cloud" && (
                <CloudStoragePicker
                  category={category}
                  onSelectionChange={setCloudSelection}
                />
              )}

              {mode === "qqmusic" && (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="file-add-qq">{t("qqmusic.parse.inputLabel")}</Label>
                    <div className="flex items-center gap-2">
                      <Input
                        id="file-add-qq"
                        value={qqInput}
                        onChange={(e) => handleQqInputChange(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void parseQQMusic();
                          }
                        }}
                        placeholder={t("qqmusic.parse.placeholder")}
                        inputMode="url"
                        maxLength={2048}
                        className="flex-1"
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        className="shrink-0"
                        disabled={busy || qqLoading}
                        onClick={() => void parseQQMusic()}
                      >
                        {qqLoading ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Search className="h-4 w-4" />
                        )}
                        {t("qqmusic.parse.button")}
                      </Button>
                    </div>
                  </div>
                  {compatibilityWarning(qqInput) && (
                    <p data-stf-compat-warning className="flex items-start gap-1.5 rounded-lg border border-honey/30 bg-honey/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-honey">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{t("media.compat.warning")}；{t("media.compat.hint")}</span>
                        </p>
                  )}
                  {qqInfo ? (
                    <>
                      {qqSearch && (
                        <div className="flex justify-start">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1.5"
                            onClick={() => {
                              setQqInfo(null);
                              setQqSelections({});
                              setQqError(null);
                              setQqInput(qqSearch.query);
                            }}
                          >
                            {t("search.backToResults")}
                          </Button>
                        </div>
                      )}
                      <QQMusicParsePanel
                        info={qqInfo}
                        loading={qqLoading}
                        error={qqError}
                        batchMode={qqBatchMode}
                        onBatchModeChange={changeQqBatchMode}
                        selections={qqSelections}
                        songs={qqSongs}
                        onToggle={toggleQQMusic}
                        onToggleAll={toggleQQMusicAll}
                        onToggleMode={toggleQQMusicMode}
                        onRetry={() => void parseQQMusic()}
                      />
                    </>
                  ) : qqSearch ? (
                    <QqSearchPanel
                      query={qqSearch.query}
                      type={qqSearch.type}
                      items={qqSearch.items}
                      hasMore={qqSearch.hasMore}
                      loading={qqLoading}
                      loadingMore={qqSearchLoadingMore}
                      error={qqError}
                      selections={qqSelections}
                      batchMode={qqBatchMode}
                      addingKey={qqAddingKey}
                      onTypeChange={(next) => {
                        setQqSearchType(next);
                        void searchQQMusic(qqSearch.query, next, 1, false);
                      }}
                      onBatchModeChange={changeQqBatchMode}
                      onToggleSong={(song) =>
                        toggleQQMusic(qqMusicSelectionKey(song.mid))
                      }
                      onToggleMode={(song) =>
                        toggleQQMusicMode(qqMusicSelectionKey(song.mid))
                      }
                      onOpenPlaylist={(id) => {
                        setQqInput(id);
                        void parseQQMusic(id, true);
                      }}
                      onAddPlay={(song) => void handleQqSearchAddPlay(song)}
                      onLoadMore={() => {
                        if (!qqSearchLoadingMore) {
                          void searchQQMusic(
                            qqSearch.query,
                            qqSearch.type,
                            qqSearch.page + 1,
                            true,
                          );
                        }
                      }}
                      onRetry={() => void parseQQMusic()}
                    />
                  ) : (
                    <QQMusicParsePanel
                      info={null}
                      loading={qqLoading}
                      error={qqError}
                      batchMode={qqBatchMode}
                      onBatchModeChange={changeQqBatchMode}
                      selections={qqSelections}
                      songs={[]}
                      onToggle={toggleQQMusic}
                      onToggleAll={toggleQQMusicAll}
                      onToggleMode={toggleQQMusicMode}
                      onRetry={() => void parseQQMusic()}
                    />
                  )}
                </div>
              )}

              {mode === "netease" && (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="file-add-url">{t("netease.parse.inputLabel")}</Label>
                    <div className="flex items-center gap-2">
                      <Input
                        id="file-add-url"
                        value={neteaseInput}
                        onChange={(e) => handleNeteaseInputChange(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void parseNetease();
                          }
                        }}
                        placeholder={t("netease.parse.placeholder")}
                        inputMode="url"
                        maxLength={2048}
                        className="flex-1"
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        className="shrink-0"
                        disabled={busy || neteaseLoading}
                        onClick={() => void parseNetease()}
                      >
                        {neteaseLoading ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Search className="h-4 w-4" />
                        )}
                        {t("netease.parse.button")}
                      </Button>
                    </div>
                  </div>
                  {compatibilityWarning(neteaseInput) && (
                    <p data-stf-compat-warning className="flex items-start gap-1.5 rounded-lg border border-honey/30 bg-honey/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-honey">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{t("media.compat.warning")}；{t("media.compat.hint")}</span>
                        </p>
                  )}
                  {neteaseInfo ? (
                    <>
                      {neteaseSearch && (
                        <div className="flex justify-start">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1.5"
                            onClick={() => {
                              setNeteaseInfo(null);
                              setNeteaseSelections({});
                              setNeteaseError(null);
                              setNeteaseInput(neteaseSearch.query);
                            }}
                          >
                            {t("search.backToResults")}
                          </Button>
                        </div>
                      )}
                      <NeteaseParsePanel
                        info={neteaseInfo}
                        loading={neteaseLoading}
                        error={neteaseError}
                        batchMode={neteaseBatchMode}
                        onBatchModeChange={changeNeteaseBatchMode}
                        selections={neteaseSelections}
                        songs={neteaseSongs}
                        onToggle={toggleNetease}
                        onToggleAll={toggleNeteaseAll}
                        onToggleMode={toggleNeteaseMode}
                        onRetry={() => void parseNetease()}
                      />
                    </>
                  ) : neteaseSearch ? (
                    <NeteaseSearchPanel
                      query={neteaseSearch.query}
                      type={neteaseSearch.type}
                      items={neteaseSearch.items}
                      hasMore={neteaseSearch.hasMore}
                      loading={neteaseLoading}
                      loadingMore={neteaseSearchLoadingMore}
                      error={neteaseError}
                      selections={neteaseSelections}
                      batchMode={neteaseBatchMode}
                      addingKey={neteaseAddingKey}
                      onTypeChange={(next) => {
                        setNeteaseSearchType(next);
                        void searchNetease(
                          neteaseSearch.query || neteaseInput,
                          next,
                          1,
                          false,
                        );
                      }}
                      onBatchModeChange={changeNeteaseBatchMode}
                      onToggleSong={(song) =>
                        toggleNetease(neteaseSelectionKey(song.id))
                      }
                      onToggleMode={(song) =>
                        toggleNeteaseMode(neteaseSelectionKey(song.id))
                      }
                      onOpenPlaylist={(id) => {
                        setNeteaseInput(String(id));
                        void parseNetease(String(id), true);
                      }}
                      onAddPlay={(song) => void handleNeteaseSearchAddPlay(song)}
                      onLoadMore={() => {
                        if (!neteaseSearchLoadingMore) {
                          void searchNetease(
                            neteaseSearch.query,
                            neteaseSearch.type,
                            neteaseSearch.page + 1,
                            true,
                          );
                        }
                      }}
                      onRetry={() => void parseNetease()}
                    />
                  ) : (
                    <NeteaseParsePanel
                      info={null}
                      loading={neteaseLoading}
                      error={neteaseError}
                      batchMode={neteaseBatchMode}
                      onBatchModeChange={changeNeteaseBatchMode}
                      selections={neteaseSelections}
                      songs={[]}
                      onToggle={toggleNetease}
                      onToggleAll={toggleNeteaseAll}
                      onToggleMode={toggleNeteaseMode}
                      onRetry={() => void parseNetease()}
                    />
                  )}
                </div>
              )}
            </div>

            {error && (
              <div className="flex shrink-0 px-6 pb-2">
                <p
                  role="alert"
                  className="flex w-full items-center gap-1.5 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-danger-ink"
                >
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  {error}
                </p>
              </div>
            )}

            {/* Fixed footer */}
            <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-white/8 px-6 py-4">
              {showSelectedCount && (
                <span className="mr-auto text-[11px] text-muted-foreground">
                  {t("room.files.selectedCount", { count: selectedCount })}
                </span>
              )}
              <Dialog.Close asChild>
                <Button type="button" variant="outline" disabled={busy}>
                  {t("common.cancel")}
                </Button>
              </Dialog.Close>
              <Button type="submit" disabled={submitDisabled}>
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
