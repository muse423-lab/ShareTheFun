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

export interface ListenState {
  queue: ListenTrack[];
  currentIndex: number;
  playback: Playback;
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
