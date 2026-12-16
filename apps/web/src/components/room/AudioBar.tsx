import { getActivityPlugin, type ActivityViewProps } from "@/activities";

/** Persistent background audio channel, rendered by the active audio plugin. */
export function AudioBar(props: ActivityViewProps) {
  const plugin = getActivityPlugin(props.envelope.kind);
  const View = plugin?.AudioView;
  if (!View) return null;
  return <View {...props} />;
}
