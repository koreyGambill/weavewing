import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type {
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ScopedThreadRef,
  ThreadId,
} from "@weave/contracts";
import { createContext } from "react";

import { threadContextRecord } from "@weave/shared/composerContextReferences";
import {
  besideTimelinePositionKey,
  openTimelineAtEnd,
} from "../components/chat/timelineScrollAnchoring";
import { getClientSettings } from "../hooks/useSettings";
import { useComposerDraftStore } from "../composerDraftStore";
import { CONVERSATION_TAB_ID, getTileGroups } from "../threadTileLayout";
import { makeRoomBesideSideArea, useToolSidebarStore } from "../toolSidebarStore";
import { requestWorkspaceFocus } from "./workspaceFocus";
import type { ToolCallDiffTarget } from "../diffPanelStore";
import {
  rightPanelHostRef,
  selectThreadRightPanelState,
  selectThreadTileLayout,
  type ThreadTilePlacement,
  useRightPanelStore,
} from "../rightPanelStore";

/** Whether an event started in the side chat pane (`data-side-chat-pane`), which the main chat ignores. */
export function isInSideChatPane(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-side-chat-pane]") !== null;
}

const paneKeyOf = (pane: Element | null | undefined) =>
  pane?.getAttribute("data-related-thread-pane") ?? null;

/** The chat opened beside the main one that `target` lies in, or null for the main chat. */
export function relatedPaneKeyOf(target: EventTarget | null): string | null {
  return target instanceof Element ? paneKeyOf(target.closest("[data-related-thread-pane]")) : null;
}

/**
 * The chat whose message box takes a key or paste from `target`: the one that holds the keyboard,
 * else the one in the active tile. Null is the main chat.
 */
export function messageBoxPaneKey(target: EventTarget | null): string | null {
  const paneKey = relatedPaneKeyOf(target);
  if (paneKey !== null) return paneKey;
  const tile = target instanceof Element ? target.closest("[data-tile-content]") : null;
  if (tile !== null && tile !== target) return null;
  return paneKeyOf((tile ?? activeTileContent())?.querySelector("[data-related-thread-pane]"));
}

/**
 * Whether `element` lies in the tile in use: the one that holds `target`, which has the keyboard,
 * else the active one. Two tiles can show the same chat, which their pane keys do not tell apart.
 */
export function isInTileInUse(element: Element | null, target: EventTarget | null): boolean {
  const own = element?.closest("[data-tile-content]") ?? null;
  const used =
    (target instanceof Element ? target.closest("[data-tile-content]") : null) ??
    activeTileContent();
  return own === null || used === null || own === used;
}

/** A lone visible tile is not marked as focused, since there is nothing to tell it apart from. */
function activeTileContent(): Element | null {
  const visible = [...document.querySelectorAll("[data-tile-content]:not([hidden])")];
  return (
    visible.find((content) => content.getAttribute("data-focused") === "true") ??
    (visible.length === 1 ? visible[0]! : null)
  );
}

/** Whether a chat beside the main one shows a message box; a deleted or unreachable one does not. */
export const relatedPaneHasMessageBox = (paneKey: string) =>
  document.querySelector(
    `[data-related-thread-pane="${CSS.escape(paneKey)}"] [data-testid="composer-editor"]`,
  ) !== null;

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
 * The chat's own thread opener, so a thread chip in its messages opens where its timeline rows do.
 * `beside` opens any thread in the tile the link setting names. Outside a chat, chips navigate.
 */
export const ThreadOpenerContext = createContext<
  | ((
      threadId: ThreadId,
      environmentId: EnvironmentId,
      relation?: "subagent",
      title?: string,
      beside?: boolean,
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
export function workspaceTabOf(host: ScopedThreadRef, target: ScopedThreadRef): string | null {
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
 * draft can be focused. A `host` shown in another thread's tiles reveals it in that thread's.
 */
export function revealWorkspaceThread(host: ScopedThreadRef, target: ScopedThreadRef): boolean {
  const workspace = rightPanelHostRef(host);
  const tabId = workspaceTabOf(workspace, target);
  if (tabId === null) return false;
  if (tabId === CONVERSATION_TAB_ID) showThreadConversation(workspace);
  else useRightPanelStore.getState().activateSurface(workspace, tabId);
  return true;
}

/** Puts a thread's chat in front in the tiles that hold it, for a link to something in it. */
export const bringChatForward = (ref: ScopedThreadRef) => void revealWorkspaceThread(ref, ref);

/**
 * Opens a thread where the link setting places it in the tiles of `host`, or of the thread whose
 * tiles show `host`, keeping that chat. A thread already there is revealed, and a tab-based side
 * chat opens as a side chat tab. A covering side area makes room, leaving focus on the opened tile.
 *
 * @example openThreadInWorkspace(routeThreadRef, delegateRef, readThreadShell(delegateRef))
 */
export function openThreadInWorkspace(
  host: ScopedThreadRef,
  target: ScopedThreadRef,
  shell: Pick<OrchestrationV2ThreadShell, "lineage" | "title"> | null,
  hint: WorkspaceThreadHint = {},
) {
  const workspace = rightPanelHostRef(host);
  openThreadTile(host, workspace, target, shell, hint, getClientSettings().linkTileDestination);
  const coveredBefore = useToolSidebarStore.getState().open;
  makeRoomBesideSideArea();
  // A closing sheet hands focus back to what opened it, which the new tile now covers.
  const tabId = workspaceTabOf(workspace, target);
  if (coveredBefore && !useToolSidebarStore.getState().open && tabId !== null)
    requestWorkspaceFocus({
      area: "document",
      selector: `[data-tile-content="${CSS.escape(tabId)}"]`,
    });
}

/**
 * Opens `target` in `host`'s tiles as a dropped thread: a thread already there keeps its one tab,
 * which `place` then moves to where it was dropped. Returns false for the workspace's own thread
 * and for a deleted one.
 */
export function placeThreadInWorkspace(
  host: ScopedThreadRef,
  target: ScopedThreadRef,
  shell:
    | (Pick<OrchestrationV2ThreadShell, "lineage" | "title"> & { readonly deletedAt: unknown })
    | null,
  hint: WorkspaceThreadHint,
  place: (tabId: string) => void,
): boolean {
  const workspace = rightPanelHostRef(host);
  if (scopedThreadKey(workspace) === scopedThreadKey(target) || shell?.deletedAt != null)
    return false;
  if (workspaceTabOf(workspace, target) === null)
    openThreadTile(host, workspace, target, shell, hint, "dropped");
  const tabId = workspaceTabOf(workspace, target);
  if (tabId === null) return false;
  place(tabId);
  return true;
}

/** What the opener knows of a thread its shell may not show, such as an omitted delegate's task. */
export interface WorkspaceThreadHint {
  /** `side-chat` opens a side chat of the host's, however nested, as its side chat tab. */
  readonly relation?: "fork" | "side-chat" | "subagent";
  readonly title?: string;
}

function openThreadTile(
  host: ScopedThreadRef,
  workspace: ScopedThreadRef,
  target: ScopedThreadRef,
  shell: Pick<OrchestrationV2ThreadShell, "lineage" | "title"> | null,
  hint: WorkspaceThreadHint,
  destination: ThreadTilePlacement,
) {
  if (revealWorkspaceThread(workspace, target)) return;
  openTimelineAtEnd(besideTimelinePositionKey(workspace, scopedThreadKey(target)));
  const panels = useRightPanelStore.getState();
  const lineage = shell?.lineage;
  if (
    target.environmentId === workspace.environmentId &&
    (hint.relation === "side-chat" ||
      (lineage?.sideChat === true &&
        lineage.sideChatAnchor === undefined &&
        lineage.parentThreadId === host.threadId))
  ) {
    panels.openSideChat(workspace, target.threadId, destination);
    return;
  }
  const relation =
    hint.relation === "subagent" || hint.relation === "fork"
      ? hint.relation
      : lineage?.relationshipToParent === "subagent" || lineage?.relationshipToParent === "fork"
        ? lineage.relationshipToParent
        : "thread";
  panels.openRelatedThread(
    workspace,
    target,
    relation,
    shell?.title ?? hint.title ?? (relation === "subagent" ? "Subagent" : "Thread"),
    destination,
  );
}
