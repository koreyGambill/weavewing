import { threadRuntimeCanArchive } from "@weave/client-runtime/state/models";
import {
  openThreadHandoff,
  ThreadHandoffSheetHost,
  useCanHandoffThread,
} from "./ThreadHandoffSheet";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useEnvironmentPresentation } from "../../state/presentation";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { AuthOrchestrationReadScope } from "@weave/contracts";
import { useState, type ReactNode } from "react";
import { useEnvironmentScope } from "../../state/session";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useWaitingCardsEnabled } from "../../state/thread-questions";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { useRecentChats } from "../layout/workspace/RecentChatsSheet";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

import { threadHeaderTitle } from "./ThreadHeaderTitle";
import {
  SETTLE_FINISHED_DELEGATES_TITLE,
  useCanSettleDelegates,
  useSettleFinishedDelegates,
} from "./settleFinishedDelegates";
import { ThreadFollowUpsSheet, type MessageMarkKind } from "./ThreadFollowUps";
import { ThreadDetailsSheet } from "./ThreadDetailsSheet";
import { ThreadNoteSheet } from "./ThreadNoteSheet";
import { ThreadChecklistSheet } from "./checklist/ThreadChecklistSheet";
import { supportsThreadAutomations, ThreadAutomationsSheet } from "./ThreadAutomationsSheet";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { openThreadFind } from "./threadFind";
import { ThreadIndexSheet, type ThreadIndexView } from "./thread-index/ThreadIndexSheet";
import { ThreadLineageSheet } from "./lineage/ThreadLineageSheet";
import { ThreadTimelineSheet } from "./timeline/ThreadTimelineSheet";
import { ThreadInspectSheet } from "./inspect/ThreadInspectSheet";

export function ThreadHeader(props: {
  readonly title: string;
  readonly thread: EnvironmentThreadShell;
  readonly projectName?: string;
  readonly computerName?: string;
  readonly parentChat?: { readonly title: string; readonly onOpen?: () => void };
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasSavedThread?: boolean;
  readonly hasThreadCwd: boolean;
  /** Resolves relative file links in the thread's artifacts. */
  readonly threadCwd?: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  /** Opens the thread's Collaboration sheet; absent where the thread has none. */
  readonly onOpenWaiting?: () => void;
  /** Opens the thread's "Questions" sheet; absent where the thread has none. */
  readonly onOpenQuestions?: () => void;
  readonly onOpenAgents?: () => void;
  readonly renderInspectorHeader?: (menu: AppBarMenu) => ReactNode;
}) {
  const goBack = useWorkspaceBackNavigation();
  const canHandoff = useCanHandoffThread(props.thread.environmentId);
  const canSettleDelegates = useCanSettleDelegates(props.thread);
  const settleDelegates = useSettleFinishedDelegates();
  const openLinkedThread = useOpenLinkedThread();
  const handoffTarget = props.thread.continuedOn ?? props.thread.continuedFrom;
  const { presentation: handoffMachine } = useEnvironmentPresentation(
    handoffTarget?.environmentId ?? null,
  );
  const recent = useRecentChats({ exclude: props.thread });
  const [openSheet, setOpenSheet] = useState<
    | MessageMarkKind
    | ThreadIndexView
    | "details"
    | "note"
    | "checklist"
    | "automations"
    | "lineage"
    | "timeline"
    | "inspect"
    | null
  >(null);
  const capabilities = useEnvironmentServerConfig(props.thread.environmentId)?.environment
    .capabilities;
  const supportsBookmarks = capabilities?.messageBookmarks === true;
  const waitingCardsEnabled = useWaitingCardsEnabled(props.thread.environmentId);
  const canReadFollowUps = useEnvironmentScope(
    props.thread.environmentId,
    AuthOrchestrationReadScope,
  );
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls);
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const items: AppBarMenuItem[] = [
    {
      id: "details",
      title: "Thread details",
      icon: "info.circle",
      onPress: () => setOpenSheet("details"),
    },
  ];
  if (!props.draft && props.hasSavedThread && canReadFollowUps) {
    items.push({
      id: "find",
      title: "Find in this thread",
      icon: "magnifyingglass",
      onPress: () => openThreadFind(scopedThreadKey(props.thread.environmentId, props.thread.id)),
    });
  }
  if (props.onOpenAgents && canReadFollowUps) {
    items.push({
      id: "agents",
      title: "Agents",
      icon: "person.2",
      onPress: props.onOpenAgents,
    });
  }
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
      title: "Collaboration",
      icon: "person.badge.clock",
      onPress: props.onOpenWaiting,
    });
  }
  if (!props.draft && canReadFollowUps) {
    if (supportsBookmarks) {
      items.push({
        id: "bookmarks",
        title: "Bookmarks",
        icon: "bookmark",
        onPress: () => setOpenSheet("bookmark"),
      });
    }
    if (props.onOpenQuestions && waitingCardsEnabled !== false) {
      items.push({
        id: "questions",
        title: "Questions",
        icon: "questionmark.bubble",
        onPress: props.onOpenQuestions,
      });
    }
    if (props.hasSavedThread) {
      items.push({
        id: "checklist",
        title: "Personal to-dos",
        icon: "checkmark.circle",
        onPress: () => setOpenSheet("checklist"),
      });
      items.push({
        id: "note",
        title: "Personal note",
        icon: "doc.text",
        onPress: () => setOpenSheet("note"),
      });
    }
    items.push({
      id: "follow-ups",
      title: "Follow-ups",
      icon: "flag",
      onPress: () => setOpenSheet("todo"),
    });
    if (props.hasSavedThread) {
      items.push(
        {
          id: "artifacts",
          title: "Artifacts",
          icon: "doc",
          onPress: () => setOpenSheet("artifacts"),
        },
        { id: "links", title: "Links", icon: "link", onPress: () => setOpenSheet("links") },
        {
          id: "lineage",
          title: "Lineage",
          icon: "point.3.connected.trianglepath.dotted",
          onPress: () => setOpenSheet("lineage"),
        },
        {
          id: "timeline",
          title: "Timeline",
          icon: "chart.bar.xaxis",
          onPress: () => setOpenSheet("timeline"),
        },
        {
          id: "inspect",
          title: "Inspect",
          icon: "stethoscope",
          onPress: () => setOpenSheet("inspect"),
        },
      );
    }
    if (supportsThreadAutomations(capabilities?.eventTriggers, props.thread.lineage)) {
      items.push({
        id: "automations",
        title: "Automations",
        icon: "calendar.badge.clock",
        onPress: () => setOpenSheet("automations"),
      });
    }
  }
  if (!props.draft && canSettleDelegates) {
    items.push({
      id: "settle-delegates",
      title: SETTLE_FINISHED_DELEGATES_TITLE,
      icon: "checkmark.circle",
      onPress: () => settleDelegates(props.thread),
    });
  }
  if (!props.draft && canHandoff && props.thread.archivedAt === null) {
    items.push({
      id: "handoff-thread",
      title: "Continue on another machine…",
      icon: "arrow.right",
      disabled: !threadRuntimeCanArchive(props.thread.runtime),
      onPress: () =>
        openThreadHandoff({ environmentId: props.thread.environmentId, threadId: props.thread.id }),
    });
  }
  if (handoffTarget) {
    items.push({
      id: "handoff-reference",
      title: props.thread.continuedOn
        ? `Continued on ${handoffTarget.environmentLabel}`
        : `Continued from ${handoffTarget.environmentLabel}`,
      disabled: handoffMachine?.connection.phase !== "connected",
      icon: "link",
      onPress: () => openLinkedThread(handoffTarget),
    });
  }
  const menu: AppBarMenu = { title: "Thread actions and details", icon: "ellipsis", items };

  return (
    <>
      {props.renderInspectorHeader ? (
        props.renderInspectorHeader(menu)
      ) : (
        <AppBar
          title={props.title}
          titleContent={threadHeaderTitle(props.thread, props.title)}
          compactControls
          onBackToList={goBack}
          onBackLongPress={recent.open}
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
          menus={[menu]}
          hideBottomBorder
        />
      )}
      {props.renderInspectorHeader ? null : recent.sheet}
      {!props.draft && (
        <ThreadHandoffSheetHost
          thread={{ environmentId: props.thread.environmentId, threadId: props.thread.id }}
        />
      )}
      {openSheet === "details" ? (
        <ThreadDetailsSheet
          thread={props.thread}
          projectName={props.projectName}
          computerName={props.computerName}
          parentChat={props.parentChat}
          savedThread={!props.draft && props.hasSavedThread === true}
          onClose={() => setOpenSheet(null)}
        />
      ) : openSheet === "note" ? (
        props.hasSavedThread ? (
          <ThreadNoteSheet
            environmentId={props.thread.environmentId}
            threadId={props.thread.id}
            onClose={() => setOpenSheet(null)}
          />
        ) : null
      ) : openSheet === "checklist" ? (
        props.hasSavedThread ? (
          <ThreadChecklistSheet
            threadRef={{ environmentId: props.thread.environmentId, threadId: props.thread.id }}
            onClose={() => setOpenSheet(null)}
          />
        ) : null
      ) : openSheet === "artifacts" || openSheet === "links" ? (
        props.hasSavedThread ? (
          <ThreadIndexSheet
            view={openSheet}
            threadRef={{ environmentId: props.thread.environmentId, threadId: props.thread.id }}
            workspaceRoot={props.threadCwd ?? null}
            onClose={() => setOpenSheet(null)}
          />
        ) : null
      ) : openSheet === "lineage" ? (
        props.hasSavedThread ? (
          <ThreadLineageSheet
            threadRef={{ environmentId: props.thread.environmentId, threadId: props.thread.id }}
            selectedThread={props.thread}
            onClose={() => setOpenSheet(null)}
          />
        ) : null
      ) : openSheet === "timeline" ? (
        props.hasSavedThread ? (
          <ThreadTimelineSheet
            threadRef={{ environmentId: props.thread.environmentId, threadId: props.thread.id }}
            onClose={() => setOpenSheet(null)}
          />
        ) : null
      ) : openSheet === "inspect" ? (
        props.hasSavedThread ? (
          <ThreadInspectSheet
            key={`${props.thread.environmentId}:${props.thread.id}`}
            threadRef={{ environmentId: props.thread.environmentId, threadId: props.thread.id }}
            onClose={() => setOpenSheet(null)}
          />
        ) : null
      ) : openSheet === "automations" ? (
        <ThreadAutomationsSheet thread={props.thread} onClose={() => setOpenSheet(null)} />
      ) : openSheet ? (
        <ThreadFollowUpsSheet
          kind={openSheet}
          environmentId={props.thread.environmentId}
          threadId={props.thread.id}
          onClose={() => setOpenSheet(null)}
        />
      ) : null}
    </>
  );
}
