import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { AppText } from "../../components/ui/AppText";
import { View, useWindowDimensions } from "react-native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { ThreadGlyph } from "./ThreadGlyph";
import { resolveThreadListV2Status, resolveThreadListV2GlyphWorking } from "./threadListV2";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { useWorkspaceSettledContentWidth } from "../layout/workspace-content-width";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

export function ThreadHeader(props: {
  readonly title: string;
  readonly thread: EnvironmentThreadShell;
  readonly subtitle: string;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  /** Opens the thread's "Waiting and history" sheet; absent where the thread has none. */
  readonly onOpenWaiting?: () => void;
}) {
  const goBack = useWorkspaceBackNavigation();
  const { width } = useWindowDimensions();
  const paneWidth = useWorkspaceSettledContentWidth() ?? width;
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls);
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const items: AppBarMenuItem[] = [];
  for (const menu of [terminalMenu, gitMenu]) {
    if (menu !== null) {
      items.push({
        id: menu.title,
        title: menu.title,
        icon: typeof menu.icon === "string" ? menu.icon : menu.icon.ios,
        items: menu.items,
      });
    }
  }
  if (props.hasThreadCwd) {
    items.push({
      id: "files",
      title: filesVisible ? "Close files" : "Open files",
      icon: "folder",
      selected: filesVisible,
      disabled: !props.gitControls.canOpenFiles,
      onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
    });
  }
  if (props.onOpenWaiting) {
    items.push({
      id: "waiting",
      title: "Waiting and history",
      icon: "person.badge.clock",
      onPress: props.onOpenWaiting,
    });
  }
  const menu: AppBarMenu = { title: "Thread actions", icon: "ellipsis", items };
  const status = resolveThreadListV2Status(props.thread);
  const titleContent = (
    <View className="min-w-0 flex-row items-center gap-2" style={{ maxWidth: paneWidth - 112 }}>
      <ThreadGlyph
        threadId={props.thread.id}
        seed={props.thread.glyphSeed}
        working={resolveThreadListV2GlyphWorking(props.thread, status)}
        attention={status === "approval" || status === "input" || status === "request"}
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

  return (
    <AppBar
      title={props.title}
      titleContent={titleContent}
      onBackToList={goBack}
      onCompose={props.draft ? undefined : startNewTask}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: "Return to chat",
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      menus={items.length > 0 ? [menu] : undefined}
      hideBottomBorder
    />
  );
}
