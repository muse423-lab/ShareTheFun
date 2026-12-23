import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertCircle,
  Check,
  Cloud,
  Disc3,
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
  type IptvChannel,
  type NeteaseResolveResponse,
  type QqResolveResponse,
} from "@/lib/api";
import { readMediaDuration } from "@/lib/media-meta";
import { categoryLabelKey, type FileCategory } from "@/lib/room-file-play";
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

type AddMode = "link" | "upload" | "folder" | "bilibili" | "netease" | "iptv" | "qqmusic" | "cloud";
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
  /** Mode selected when the dialog opens (link / upload / folder). */
  initialMode?: AddMode;
  onCreated: () => void;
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
  initialMode = "link",
  onCreated,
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
  async function parseBilibili(raw?: string) {
    const input = (raw ?? biliInput).trim();
    const reqId = ++biliReqRef.current;
    setBiliInfo(null);
    setBiliSelections({});
    setBiliError(null);
    if (!input) {
      setBiliLoading(false);
      setBiliError(t("room.files.parse.empty"));
      return;
    }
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
    setBiliError(null);
    setBiliInfo(null);
    setBiliSelections({});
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
  async function parseQQMusic(raw?: string) {
    const input = (raw ?? qqInput).trim();
    const reqId = ++qqReqRef.current;
    setQqInfo(null);
    setQqSelections({});
    setQqError(null);
    if (!input) {
      setQqLoading(false);
      setQqError(t("room.files.parse.empty"));
      return;
    }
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
    setQqError(null);
    setQqInfo(null);
    setQqSelections({});
  }

  // ---- NetEase parse ----
  async function parseNetease(raw?: string) {
    const input = (raw ?? neteaseInput).trim();
    const reqId = ++neteaseReqRef.current;
    setNeteaseInfo(null);
    setNeteaseSelections({});
    setNeteaseError(null);
    if (!input) {
      setNeteaseLoading(false);
      setNeteaseError(t("room.files.parse.empty"));
      return;
    }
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
    setNeteaseError(null);
    setNeteaseInfo(null);
    setNeteaseSelections({});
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

  async function handleBilibiliAdd() {
    if (!biliInfo) return;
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

  async function handleQQMusicAdd() {
    if (!qqInfo) return;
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

  async function handleNeteaseAdd() {
    if (!neteaseInfo) return;
    if (selectedNetease.length === 0) {
      setError(t("netease.parse.noneSelected"));
      return;
    }
    setPending(true);
    setError(null);
    try {
      const multi = selectedNetease.length > 1;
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
      const width = Math.max(2, String(selectedNetease.length).length);
      for (let i = 0; i < selectedNetease.length; i++) {
        const song = selectedNetease[i];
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

  // ---- Cloud storage add ----
  async function handleCloudAdd() {
    if (!cloudSelection || cloudSelection.files.length === 0) {
      setError(t("cloud.picker.noneSelected"));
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
      for (const file of cloudSelection.files.slice(0, MAX_CLOUD_PICKER_FILES)) {
        await api.rooms.createItem(code, {
          name: file.name.slice(0, 80),
          url: "",
          mediaType: file.mediaType,
          duration: 0,
          direct: file.direct,
          parentId: targetParent,
          source: "storage",
          storageId: cloudSelection.storageId,
          remotePath: file.remotePath,
          artist: file.artist || null,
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
    const displayName = (
      singleName ||
      (audioFiles.length > 0
        ? stripExt(audioFiles[0].name)
        : stripExt(lyricFiles[0]?.name ?? ""))
    ).slice(0, 80);
    setPending(true);
    setUploading(true);
    setProgress(0);
    let created = 0;
    try {
      for (const audio of audioFiles) {
        setProgress(0);
        const audioRelay = await api.rooms.uploadRelay(code, audio, setProgress);
        const durationSec = await readMediaDuration(audioRelay.url, "audio");
        const fallbackName = stripExt(audio.name);
        const itemName = (
          audioFiles.length === 1 ? singleName || fallbackName : fallbackName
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
      for (const lyric of lyricFiles) {
        setProgress(0);
        const lyricRelay = await api.rooms.uploadRelay(code, lyric, setProgress);
        const sharedName = audioFiles.length <= 1 && lyricFiles.length === 1;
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
  let submitDisabled = busy;
  if (mode === "folder") {
    submitLabel = t("room.files.add.submit.folder");
  } else if (mode === "upload") {
    submitLabel = t("room.files.add.submit.upload");
  } else if (mode === "bilibili") {
    submitLabel = t("bilibili.parse.addSelected", { count: selectedBili.length });
    submitDisabled = busy || !biliInfo || selectedBili.length === 0;
  } else if (mode === "netease") {
    submitLabel = t("netease.parse.addSelected", { count: selectedNetease.length });
    submitDisabled = busy || !neteaseInfo || selectedNetease.length === 0;
  } else if (mode === "iptv") {
    submitLabel = t("iptv.addSelected", { count: selectedIptv.length });
    submitDisabled = busy || iptvLoading || selectedIptv.length === 0;
  } else if (mode === "qqmusic") {
    submitLabel =
      qqInfo?.kind === "playlist"
        ? t("qqmusic.parse.addSelected", { count: selectedQQ.length })
        : t("qqmusic.parse.add");
    submitDisabled = busy || qqLoading || !qqInfo || selectedQQ.length === 0;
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

  const multiUpload =
    mode === "upload" &&
    (category === "watch"
      ? watchFiles.length > 1
      : audioFiles.length > 1 || lyricFiles.length > 1);

  const showSelectedCount =
    (mode === "bilibili" && biliInfo) ||
    (mode === "netease" && neteaseInfo) ||
    (mode === "qqmusic" && qqInfo?.kind === "playlist") ||
    (mode === "cloud" && Boolean(cloudSelection)) ||
    mode === "iptv";
  const selectedCount =
    mode === "bilibili"
      ? selectedBili.length
      : mode === "iptv"
        ? selectedIptv.length
        : mode === "qqmusic"
          ? selectedQQ.length
          : mode === "cloud"
            ? (cloudSelection?.files.length ?? 0)
            : selectedNetease.length;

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

              {mode !== "bilibili" && mode !== "netease" && mode !== "iptv" && mode !== "qqmusic" && mode !== "cloud" && !multiUpload && (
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
                  </div>
                  <BilibiliParsePanel
                    info={biliInfo}
                    loading={biliLoading}
                    error={biliError}
                    batchMode={biliBatchMode}
                    onBatchModeChange={setBiliBatchMode}
                    selections={biliSelections}
                    current={biliLists.current}
                    season={biliLists.season}
                    onToggle={toggleBili}
                    onToggleAll={toggleBiliAll}
                    onToggleMode={toggleBiliMode}
                    onRetry={() => void parseBilibili()}
                  />
                </div>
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
                  <QQMusicParsePanel
                    info={qqInfo}
                    loading={qqLoading}
                    error={qqError}
                    batchMode={qqBatchMode}
                    onBatchModeChange={setQqBatchMode}
                    selections={qqSelections}
                    songs={qqSongs}
                    onToggle={toggleQQMusic}
                    onToggleAll={toggleQQMusicAll}
                    onToggleMode={toggleQQMusicMode}
                    onRetry={() => void parseQQMusic()}
                  />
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
                  <NeteaseParsePanel
                    info={neteaseInfo}
                    loading={neteaseLoading}
                    error={neteaseError}
                    batchMode={neteaseBatchMode}
                    onBatchModeChange={setNeteaseBatchMode}
                    selections={neteaseSelections}
                    songs={neteaseSongs}
                    onToggle={toggleNetease}
                    onToggleAll={toggleNeteaseAll}
                    onToggleMode={toggleNeteaseMode}
                    onRetry={() => void parseNetease()}
                  />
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
