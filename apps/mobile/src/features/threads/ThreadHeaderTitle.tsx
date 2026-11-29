import { use } from "react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { View, useWindowDimensions } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { HeaderItemsWidthContext } from "../../native/header-items-width";
import { useWorkspaceSettledContentWidth } from "../layout/workspace-content-width";
import { ThreadGlyph } from "./ThreadGlyph";
import { resolveThreadListV2GlyphWorking, resolveThreadListV2Status } from "./threadListV2";

export function threadHeaderTitle(thread: EnvironmentThreadShell, title: string) {
  const status = resolveThreadListV2Status(thread);
  return (
    <ThreadHeaderTitle
      title={title}
      threadId={thread.id}
      seed={thread.glyphSeed}
      working={resolveThreadListV2GlyphWorking(thread, status)}
      attention={status === "approval" || status === "input" || status === "request"}
    />
  );
}

function ThreadHeaderTitle(props: {
  readonly title: string;
  readonly threadId: string;
  readonly seed: number | undefined;
  readonly working: boolean;
  readonly attention: boolean;
}) {
  const { width } = useWindowDimensions();
  const paneWidth = useWorkspaceSettledContentWidth() ?? width;
  const headerItemsWidth = use(HeaderItemsWidthContext) ?? 128;
  const titleWidth = Math.max(0, paneWidth - headerItemsWidth + 4);
  return (
    <View className="min-w-0 flex-row items-center gap-4" style={{ width: titleWidth }}>
      <ThreadGlyph
        threadId={props.threadId}
        seed={props.seed}
        working={props.working}
        attention={props.attention}
        size={44}
        markSize={40}
      />
      <AppText
        className="min-w-0 shrink text-base leading-5 font-t3-bold text-header-foreground"
        numberOfLines={2}
      >
        {props.title}
      </AppText>
    </View>
  );
}
