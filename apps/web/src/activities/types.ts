import type { ComponentType } from "react";

import type { MessageKey } from "@/i18n";
import type { ChannelEnvelope } from "@/lib/activity-types";

export interface ActionResult {
  ok: boolean;
  error?: string;
}

/** Sends a server-validated activity action for a channel. */
export type ActivityActionSender = (
  channel: "stage" | "audio",
  action: string,
  data?: Record<string, unknown>,
) => Promise<ActionResult>;

/** Props passed to compiled-in activity plugin views. */
export interface ActivityViewProps {
  envelope: ChannelEnvelope;
  /** Room code, needed for uploading media to the room relay. */
  roomCode: string;
  /** User id of the viewer (for turn-based / player-specific game views). */
  currentUserId: string;
  /** Per-user secret payload for this activity (e.g. the drawing word). */
  privateData?: unknown;
  canControl: boolean;
  /** Stable function returning estimated server time in Unix ms. */
  serverNow: () => number;
  clockOffset: number;
  clockSynced: boolean;
  sendAction: ActivityActionSender;
}

/**
 * Frontend half of an activity plugin. Server half lives in
 * apps/server/internal/activity; both share the same event/state shapes.
 */
export interface ActivityPlugin {
  kind: string;
  titleKey: MessageKey;
  /** Rendered inside the main stage when this activity is foreground. */
  StageView?: ComponentType<ActivityViewProps>;
  /** Rendered in the persistent background audio bar. */
  AudioView?: ComponentType<ActivityViewProps>;
}

const registry = new Map<string, ActivityPlugin>();

export function registerActivity(plugin: ActivityPlugin): void {
  registry.set(plugin.kind, plugin);
}

export function getActivityPlugin(kind: string): ActivityPlugin | undefined {
  return registry.get(kind);
}

export function listStagePlugins(): ActivityPlugin[] {
  return [...registry.values()].filter((p) => p.StageView);
}
