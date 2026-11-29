import { AppBar } from "../../components/ui/AppBar";
import { useAtomValue } from "@effect/atom-react";
import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useThreadHistoryMenu } from "../layout/workspace/thread-history-menu";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

import { threadHeaderTitle } from "./ThreadHeaderTitle";

export function ThreadHeader(props: {
  readonly title: string;
  readonly thread: EnvironmentThreadShell;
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
  const selectDetail = useSelectWorkspaceDetail();
  const backHistory = useThreadHistoryMenu(
    useAtomValue(steadyNavigationThreadShellsAtom),
    (thread) =>
      selectDetail({
        name: "Thread",
        params: { environmentId: thread.environmentId, threadId: thread.id },
      }),
    { environmentId: props.thread.environmentId, threadId: props.thread.id },
  );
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

  return (
    <AppBar
      title={props.title}
      titleContent={threadHeaderTitle(props.thread, props.title)}
      compactControls
      onBackToList={goBack}
      backHistory={backHistory}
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
