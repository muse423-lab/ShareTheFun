import { registerActivity } from "./types";
import { WatchActivityView } from "./watch/WatchActivityView";
import { ListenView } from "./listen/ListenView";
import { ScreenActivityView } from "./screen/ScreenActivityView";
import { GomokuView } from "./gomoku/GomokuView";
import { DrawView } from "./draw/DrawView";

// Built-in plugins are registered at module load (compiled-in, no dynamic loading).
registerActivity({
  kind: "watch",
  titleKey: "feature.watch",
  StageView: WatchActivityView,
});

registerActivity({
  kind: "listen",
  titleKey: "feature.listen",
  StageView: ListenView,
});

registerActivity({
  kind: "screen",
  titleKey: "feature.screen",
  StageView: ScreenActivityView,
});

registerActivity({
  kind: "gomoku",
  titleKey: "feature.gomoku",
  StageView: GomokuView,
});

registerActivity({
  kind: "draw",
  titleKey: "feature.draw",
  StageView: DrawView,
});

export { getActivityPlugin, listStagePlugins } from "./types";
export type {
  ActionResult,
  ActivityPlugin,
  ActivityViewProps,
  ActivityActionSender,
} from "./types";
