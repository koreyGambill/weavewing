import { use } from "react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { View, useWindowDimensions } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { HeaderItemsWidthContext } from "../../native/header-items-width";
import { useWorkspaceSettledContentWidth } from "../layout/workspace-content-width";
import { ThreadGlyph } from "./ThreadGlyph";
import { resolveThreadListV2GlyphWorking, resolveThreadListV2Status } from "./threadListV2";

export function threadHeaderTitle(
  thread: EnvironmentThreadShell,
  title: string,
  subtitle?: string,
) {
  const status = resolveThreadListV2Status(thread);
  return (
    <ThreadHeaderTitle
      title={title}
      subtitle={subtitle}
      threadId={thread.id}
      seed={thread.glyphSeed}
      working={resolveThreadListV2GlyphWorking(thread, status)}
      attention={status === "approval" || status === "input" || status === "request"}
    />
  );
}

function ThreadHeaderTitle(props: {
  readonly title: string;
  readonly subtitle: string | undefined;
  readonly threadId: string;
  readonly seed: number | undefined;
  readonly working: boolean;
  readonly attention: boolean;
}) {
  const { width } = useWindowDimensions();
  const paneWidth = useWorkspaceSettledContentWidth() ?? width;
  const headerItemsWidth = use(HeaderItemsWidthContext) ?? 128;
  const maxWidth = Math.max(0, paneWidth - headerItemsWidth - 16);
  return (
    <View className="min-w-0 flex-row items-center gap-2" style={{ maxWidth }}>
      <ThreadGlyph
        threadId={props.threadId}
        seed={props.seed}
        working={props.working}
        attention={props.attention}
      />
      <View className="min-w-0 shrink">
        <AppText className="text-base font-t3-bold text-header-foreground" numberOfLines={1}>
          {props.title}
        </AppText>
        {props.subtitle ? (
          <AppText className="text-xs text-foreground-muted" numberOfLines={1}>
            {props.subtitle}
          </AppText>
        ) : null}
      </View>
    </View>
  );
}
