import { use } from "react";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@weave/contracts";
import { Platform, View, useWindowDimensions } from "react-native";
import { EnvironmentAccentDot } from "../../components/EnvironmentAccent";
import { AppText } from "../../components/ui/AppText";
import { HeaderItemsWidthContext } from "../../native/header-items-width";
import { useThreadActivity } from "../../state/thread-standings";
import { useEnvironmentAccent } from "../../state/environment-accents";
import { useWorkspaceSettledContentWidth } from "../layout/workspace-content-width";
import { ThreadGlyph } from "./ThreadGlyph";
import { resolveThreadListV2Status } from "./threadListV2";

// The iOS bar keeps its height at every text size, so two larger lines would cover the clock.
const TITLE_MAX_FONT_SCALE = Platform.OS === "ios" ? 1.35 : undefined;

export function threadHeaderTitle(thread: EnvironmentThreadShell, title: string) {
  const status = resolveThreadListV2Status(thread);
  return (
    <ThreadHeaderTitle
      title={title}
      environmentId={thread.environmentId}
      threadId={thread.id}
      seed={thread.glyphSeed}
      attention={status === "approval" || status === "input"}
    />
  );
}

function ThreadHeaderTitle(props: {
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly seed: number | undefined;
  readonly attention: boolean;
}) {
  const { width } = useWindowDimensions();
  const working =
    useThreadActivity({ environmentId: props.environmentId, id: props.threadId }) === "working";
  const paneWidth = useWorkspaceSettledContentWidth() ?? width;
  const headerItemsWidth = use(HeaderItemsWidthContext) ?? 128;
  const titleWidth = Math.max(0, paneWidth - headerItemsWidth + 4);
  const accent = useEnvironmentAccent(props.environmentId);
  return (
    <View className="min-w-0 flex-row items-center gap-4" style={{ width: titleWidth }}>
      <ThreadGlyph
        threadId={props.threadId}
        seed={props.seed}
        working={working}
        attention={props.attention}
        size={44}
        markSize={40}
      />
      <View className="min-w-0 shrink flex-row items-center gap-1.5">
        <AppText
          className="min-w-0 shrink text-base leading-5 font-weave-bold text-header-foreground"
          numberOfLines={2}
          maxFontSizeMultiplier={TITLE_MAX_FONT_SCALE}
        >
          {props.title}
        </AppText>
        {accent ? <EnvironmentAccentDot accent={accent} /> : null}
      </View>
    </View>
  );
}
