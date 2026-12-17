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
  url: string;
  duration?: number;
  addedBy?: string;
}

export type ListenPlayMode = "list" | "one" | "shuffle";

export interface ListenState {
  queue: ListenTrack[];
  currentIndex: number;
  playback: Playback;
  mode?: ListenPlayMode;
}

export interface WatchSource {
  kind: "vod" | "live";
  url: string;
  title?: string;
  duration?: number;
}

export interface WatchState {
  source: WatchSource;
  playback: Playback;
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
