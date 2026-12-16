import { registerActivity } from "./types";
import { WatchActivityView } from "./watch/WatchActivityView";
import { ListenAudioView } from "./listen/ListenAudioView";

// Built-in plugins are registered at module load (compiled-in, no dynamic loading).
registerActivity({
  kind: "watch",
  titleKey: "feature.watch",
  StageView: WatchActivityView,
});

registerActivity({
  kind: "listen",
  titleKey: "feature.listen",
  AudioView: ListenAudioView,
});

export { getActivityPlugin, listStagePlugins } from "./types";
export type { ActivityPlugin, ActivityViewProps, ActivityActionSender } from "./types";
