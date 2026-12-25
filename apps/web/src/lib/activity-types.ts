/** Activity state shapes mirrored from apps/server/internal/activity. */

export type PlaybackStatus = "idle" | "playing" | "paused";

export interface Anchor {
  /** Media position in seconds at serverTime. */
  pos: number;
  /** Server Unix ms when this anchor was set. */
  serverTime: number;
  /** Seconds of media per second; 1 playing, 0 frozen (paused/idle). */
  rate: number;
}

export interface Playback {
  status: PlaybackStatus;
  anchor: Anchor;
}

export interface ListenTrack {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  url: string;
  duration?: number;
  addedBy?: string;
  /** Room library file id when this playlist is backed by a file-management folder. */
  fileId?: string;
  cover?: string;
  /** true = client connects to url directly instead of through the server proxy. */
  direct?: boolean;
  /** "" / absent for ordinary URLs, "bilibili", "netease" or "qq" when resolved at play time. */
  source?: string;
  bvid?: string;
  cid?: number;
  neteaseId?: number;
  qqMid?: string;
  /** "emby" or "jellyfin" for media-server backed audio stream URLs. */
  storageType?: string;
}

export type ListenPlayMode = "list" | "one" | "shuffle";

export interface ListenState {
  queue: ListenTrack[];
  currentIndex: number;
  playback: Playback;
  mode?: ListenPlayMode;
  /** "root" or a file-management folder id backing this playlist. */
  folderId?: string;
  folderName?: string;
}

export interface WatchSource {
  kind: "vod" | "live";
  url: string;
  title?: string;
  duration?: number;
  /** true = client connects to url directly instead of through the server proxy. */
  direct?: boolean;
  /** "" / absent for ordinary URLs, "bilibili", "netease", "qq" or "hongguo" when resolved at play time. */
  source?: string;
  /** Room library file id backing this source (for next-episode tracking). */
  fileId?: string;
  bvid?: string;
  cid?: number;
  liveRoomId?: number;
  /** Hongguo short-drama id when source is "hongguo". */
  dramaId?: string;
  /** Hongguo episode id when source is "hongguo". */
  episodeId?: string;
  /** True when the server may auto-advance to the next episode in the folder. */
  autoNext?: boolean;
  /** "emby" or "jellyfin" for media-server backed stream URLs. */
  storageType?: string;
}

export interface WatchState {
  source: WatchSource;
  playback: Playback;
  /** Server-maintained: whether the current auto-next chain already skipped one failure. */
  autoNextSkipped?: boolean;
}

export interface ScreenState {
  presenterId: string;
  presenterName: string;
  title?: string;
  startedAt: number;
}

export interface GomokuPlayer {
  userId: string;
  name: string;
}

export interface GomokuMove {
  r: number;
  c: number;
  color: number;
}

export interface GomokuState {
  board: number[][];
  turn: number;
  players: Record<string, GomokuPlayer>;
  status: "waiting" | "playing" | "won" | "draw";
  winner?: number;
  winningLine?: [number, number][];
  lastMove?: GomokuMove;
  moveCount: number;
  startedAt?: number;
}

export interface DrawPlayer {
  userId: string;
  name: string;
}

export interface DrawStroke {
  id: number;
  points: [number, number][];
  color: string;
  width: number;
}

export interface DrawNotice {
  id: string;
  text: string;
  at: number;
}

export interface DrawState {
  phase: "lobby" | "choosing" | "drawing" | "roundEnd" | "ended";
  round: number;
  totalRounds: number;
  drawerId?: string;
  drawerName?: string;
  players: DrawPlayer[];
  scores: Record<string, number>;
  guessedUserIds: string[];
  category?: string;
  wordLength?: number;
  wordMask?: string;
  revealedWord?: string;
  startsAt?: number;
  endsAt?: number;
  strokes: DrawStroke[];
  notices: DrawNotice[];
}


export interface XiangqiPlayer {
  userId: string;
  name: string;
}

export interface XiangqiMove {
  fromR: number;
  fromC: number;
  toR: number;
  toC: number;
}

export interface XiangqiState {
  board: number[][];
  turn: number;
  players: Record<string, XiangqiPlayer>;
  status: "waiting" | "playing" | "won";
  winner?: number;
  winReason?: string;
  check?: boolean;
  lastMove?: XiangqiMove;
  moveCount: number;
  startedAt?: number;
}

export interface WeiqiPlayer {
  userId: string;
  name: string;
}

export interface WeiqiMove {
  r: number;
  c: number;
  color: number;
  pass?: boolean;
}

export interface WeiqiState {
  size: number;
  board: number[][];
  turn: number;
  players: Record<string, WeiqiPlayer>;
  status: "waiting" | "playing" | "won";
  result?: string;
  winReason?: string;
  blackScore?: number;
  whiteScore?: number;
  blackCaptures: number;
  whiteCaptures: number;
  lastMove?: WeiqiMove;
  passStreak: number;
  moveCount: number;
  startedAt?: number;
}

export interface DdzPlayer {
  userId: string;
  name: string;
}

export interface DdzCombo {
  type: string;
  rank: number;
  cards: number;
  length?: number;
}

export interface DdzPlay {
  seat: number;
  cards: number[];
  combo: DdzCombo;
}

export interface DdzState {
  players: Record<string, DdzPlayer>;
  status: "waiting" | "bidding" | "playing" | "won";
  handCounts: number[];
  landlord: number;
  bidTurn: number;
  bidStart: number;
  bidActions: number;
  highestBid: number;
  highestBidder: number;
  kitty?: number[];
  turn: number;
  lastPlay?: DdzPlay;
  passCount: number;
  winner?: string;
  moveCount: number;
  startedAt?: number;
}

export interface DdzPrivateData {
  seat?: number;
  hand?: number[];
}

/** Envelope shared by `activity.state` events and room snapshots. */
export interface ChannelEnvelope {
  channel: "stage" | "audio";
  kind: string;
  state: unknown;
  updatedBy?: string;
  updatedAt: number;
}

export const emptyStageEnvelope: ChannelEnvelope = {
  channel: "stage",
  kind: "",
  state: null,
  updatedAt: 0,
};

export const emptyAudioEnvelope: ChannelEnvelope = {
  channel: "audio",
  kind: "listen",
  state: null,
  updatedAt: 0,
};
