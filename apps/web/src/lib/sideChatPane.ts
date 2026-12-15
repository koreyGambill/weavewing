import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type {
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ScopedThreadRef,
  ThreadId,
} from "@weave/contracts";
import { createContext } from "react";

import { threadContextRecord } from "@weave/shared/composerContextReferences";
import { getClientSettings } from "../hooks/useSettings";
import { useComposerDraftStore } from "../composerDraftStore";
import { CONVERSATION_TAB_ID, getTileGroups } from "../threadTileLayout";
import { makeRoomBesideSideArea, useToolSidebarStore } from "../toolSidebarStore";
import { requestWorkspaceFocus } from "./workspaceFocus";
import type { ToolCallDiffTarget } from "../diffPanelStore";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
} from "../rightPanelStore";

/** Whether an event started in the side chat pane (`data-side-chat-pane`), which the main chat ignores. */
export function isInSideChatPane(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-side-chat-pane]") !== null;
}

/**
 * Opens an embedded side chat's tool diffs in its parent's diff panel and runs its shell commands
 * in the parent's terminal drawer, since the embedded view hides its own. Other panel actions reach
 * the parent through `hostRightPanel`; diff selection and the drawer are not panel state.
 */
export interface SideChatParentPanel {
  readonly hostRef: ScopedThreadRef;
  readonly openToolDiff: (target: ToolCallDiffTarget) => void;
  readonly runShellCommand: (command: string) => void;
}

export interface InlineSideChatExpansion {
  readonly children: ReadonlySet<ThreadId>;
  readonly setOpen: (id: ThreadId, open: boolean) => void;
}

export const RelatedThreadWorkspaceContext = createContext<ScopedThreadRef | null>(null);

/**
 * The chat's own thread opener, so a thread chip in its messages opens where its timeline rows do,
 * in the tile the link setting names. Outside a chat, chips navigate.
 */
export const ThreadOpenerContext = createContext<
  | ((
      threadId: ThreadId,
      environmentId: EnvironmentId,
      relation?: "subagent",
      title?: string,
    ) => void)
  | null
>(null);

/**
 * Opens a tab-based side chat on its parent route. Other threads have their own routes.
 */
export function resolveThreadOpenRoute(
  threadRef: ScopedThreadRef,
  thread: Pick<OrchestrationV2ThreadShell, "lineage"> | null,
): ScopedThreadRef {
  const parentThreadId =
    thread?.lineage.sideChat === true && thread.lineage.sideChatAnchor === undefined
      ? thread.lineage.parentThreadId
      : null;
  if (parentThreadId === null) return threadRef;
  const parentRef = scopeThreadRef(threadRef.environmentId, parentThreadId);
  useRightPanelStore
    .getState()
    .openSideChat(parentRef, threadRef.threadId, getClientSettings().linkTileDestination);
  return parentRef;
}

/** Stages the side chat in its parent's draft using the composer’s removable thread reference. */
export function bringThreadToDraft(parent: ScopedThreadRef, child: ScopedThreadRef, title: string) {
  useComposerDraftStore.getState().addThreadContexts(parent, [threadContextRecord(child, title)], {
    insertAtCaret: false,
  });
}

/** Selects the thread's main chat tile, including when a side chat shares that tile. */
export function showThreadConversation(ref: ScopedThreadRef) {
  const panels = useRightPanelStore.getState();
  const layout = selectThreadTileLayout(panels.byThreadKey, ref);
  const group = getTileGroups(layout).find((group) => group.tabs.includes(CONVERSATION_TAB_ID));
  if (group)
    panels.applyTileAction(ref, {
      type: "activate",
      groupId: group.id,
      tabId: CONVERSATION_TAB_ID,
    });
}

/** Reveals and focuses a specific thread's composer after a tab switch or navigation. */
export function focusThreadDraft(ref: ScopedThreadRef, reveal?: "center") {
  showThreadConversation(ref);
  requestWorkspaceFocus({
    area: "document",
    ...(reveal ? { reveal } : {}),
    selector: `[data-chat-composer-thread="${CSS.escape(scopedThreadKey(ref))}"] [contenteditable="true"]`,
  });
}

/** The tab in `host`'s tiles already showing `target`, as a related thread or its side chat. */
function workspaceTabOf(host: ScopedThreadRef, target: ScopedThreadRef): string | null {
  const targetKey = scopedThreadKey(target);
  if (scopedThreadKey(host) === targetKey) return CONVERSATION_TAB_ID;
  const panels = useRightPanelStore.getState();
  const tab = selectThreadRightPanelState(panels.byThreadKey, host).surfaces.find((surface) =>
    surface.kind === "related-thread"
      ? scopedThreadKey(surface.threadRef) === targetKey
      : surface.kind === "side-chat" &&
        scopedThreadKey(scopeThreadRef(host.environmentId, surface.threadId)) === targetKey,
  );
  return tab?.id ?? null;
}

/**
 * Reveals a thread already in the workspace, as a related thread tab or a side chat tab, so its
 * draft can be focused.
 */
export function revealWorkspaceThread(host: ScopedThreadRef, target: ScopedThreadRef): boolean {
  const tabId = workspaceTabOf(host, target);
  if (tabId === null) return false;
  if (tabId === CONVERSATION_TAB_ID) showThreadConversation(host);
  else useRightPanelStore.getState().activateSurface(host, tabId);
  return true;
}

/**
 * Opens a thread in the host's tiles where the link setting places them, keeping the host's chat.
 * A thread already there is revealed, and the host's tab-based side chat opens as its side chat
 * tab. A side area covering the tiles makes room, leaving focus on the opened tile.
 *
 * @example openThreadInWorkspace(routeThreadRef, delegateRef, readThreadShell(delegateRef))
 */
export function openThreadInWorkspace(
  host: ScopedThreadRef,
  target: ScopedThreadRef,
  shell: Pick<OrchestrationV2ThreadShell, "lineage" | "title"> | null,
  hint: WorkspaceThreadHint = {},
) {
  openThreadTile(host, target, shell, hint);
  const coveredBefore = useToolSidebarStore.getState().open;
  makeRoomBesideSideArea();
  // A closing sheet hands focus back to what opened it, which the new tile now covers.
  const tabId = workspaceTabOf(host, target);
  if (coveredBefore && !useToolSidebarStore.getState().open && tabId !== null)
    requestWorkspaceFocus({
      area: "document",
      selector: `[data-tile-content="${CSS.escape(tabId)}"]`,
    });
}

/** What the opener knows of a thread its shell may not show, such as an omitted delegate's task. */
export interface WorkspaceThreadHint {
  /** `side-chat` opens a side chat of the host's, however nested, as its side chat tab. */
  readonly relation?: "fork" | "side-chat" | "subagent";
  readonly title?: string;
}

function openThreadTile(
  host: ScopedThreadRef,
  target: ScopedThreadRef,
  shell: Pick<OrchestrationV2ThreadShell, "lineage" | "title"> | null,
  hint: WorkspaceThreadHint,
) {
  if (revealWorkspaceThread(host, target)) return;
  const panels = useRightPanelStore.getState();
  const destination = getClientSettings().linkTileDestination;
  const lineage = shell?.lineage;
  if (
    target.environmentId === host.environmentId &&
    (hint.relation === "side-chat" ||
      (lineage?.sideChat === true &&
        lineage.sideChatAnchor === undefined &&
        lineage.parentThreadId === host.threadId))
  ) {
    panels.openSideChat(host, target.threadId, destination);
    return;
  }
  const relation =
    hint.relation === "subagent" || hint.relation === "fork"
      ? hint.relation
      : lineage?.relationshipToParent === "subagent" || lineage?.relationshipToParent === "fork"
        ? lineage.relationshipToParent
        : "thread";
  panels.openRelatedThread(
    host,
    target,
    relation,
    shell?.title ?? hint.title ?? (relation === "subagent" ? "Subagent" : "Thread"),
    destination,
  );
}
