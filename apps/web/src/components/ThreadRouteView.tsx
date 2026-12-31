import { respondToConfirmDialog } from "../confirmDialog";
import { isEditableFocused } from "../lib/editableFocus";
import { useComposerHandleContext } from "../composerHandleContext";
import {
  followAddress,
  isThreadOpening,
  OutgoingConversationCheck,
  threadHandoffStore,
} from "../threadHandoff";
import { retainThreadOverlaysForThread } from "./chat/threadOverlayRetention";
import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@weave/client-runtime/environment";
import { parseThreadKey, threadKey } from "@weave/client-runtime/state/entities";
import { visibilityParentKey } from "@weave/client-runtime/state/threads";
import type { ScopedThreadRef } from "@weave/contracts";
import * as Option from "effect/Option";
import { Navigate, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import ChatView from "./ChatView";
import { BackgroundThreadContext } from "./chat/backgroundThread";
import { OpeningThreadCover } from "./chat/OpeningThreadCover";
import { useTypedAhead } from "./chat/useTypedAhead";
import { cn } from "~/lib/utils";
import { SidebarInset } from "./ui/sidebar";
import { OutgoingConversation } from "./WorkspaceTitlebar";
import {
  PanelAnimationSuppressionProvider,
  useHeldPanelAnimationSuppression,
} from "../panelAnimations";
import { useComposerDraftStore } from "../composerDraftStore";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import {
  useEnvironmentThreadRefs,
  useAnyEnvironmentHiding,
  useQuietThreadShell,
} from "../state/entities";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentShellStatus } from "../state/shell";
import { environmentThreadShells, threadFamilies, useEnvironmentThread } from "../state/threads";
import {
  buildThreadRouteParams,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
  threadKeyOfPathname,
  threadRouteTargetKey,
  type ThreadRouteTarget,
} from "../threadRoutes";

/**
 * Keeps the family of an open thread the shell leaves out (an older settled thread) in the shell
 * rows until the route leaves it, so every reader of its shell row finds it.
 */
function useOpenThreadFamily(threadRef: ScopedThreadRef | null, missing: boolean) {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  // Sticks to the route thread, so the row the family brings in does not release it.
  const [mountedKey, setMountedKey] = useState<string | null>(null);
  const nextKey = missing || mountedKey === key ? key : null;
  if (nextKey !== mountedKey) setMountedKey(nextKey);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- holds the open thread's family in the thread family registry until the route leaves it
  useEffect(() => {
    const ref = mountedKey === null ? null : parseScopedThreadKey(mountedKey);
    if (ref === null) return;
    return threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId);
  }, [mountedKey]);
}

const OUTGOING_INPUT_EVENTS = [
  "keydown",
  "beforeinput",
  "paste",
  "drop",
  "pointerdown",
  "click",
  "submit",
] as const;

/**
 * Rendered unkeyed by the `_chat` layout, so moving between server threads reuses one ChatView.
 * `background` keeps it mounted under Settings or Usage; `inert` also blocks input. `openingRef`
 * is the thread about to replace this one: it covers the view and suspends its redirects.
 */
export function ThreadRouteView({
  target,
  openingRef = null,
  background = false,
  inert = background,
}: {
  target: ThreadRouteTarget;
  openingRef?: ScopedThreadRef | null;
  background?: boolean;
  inert?: boolean;
}) {
  const navigate = useNavigate();
  const panelAnimationsSuppressed = useHeldPanelAnimationSuppression(openingRef !== null);
  const draftId = target.kind === "draft" ? target.draftId : null;
  const draftSession = useComposerDraftStore((store) =>
    draftId === null ? null : store.getDraftSession(draftId),
  );
  const draftRedirect = useComposerDraftStore((store) =>
    draftId === null ? null : store.getPromotedDraftRedirect(draftId),
  );
  const serverThreadRef = target.kind === "server" ? target.threadRef : null;
  const serverThreadShell = useQuietThreadShell(serverThreadRef);
  const shellStatus = useEnvironmentShellStatus(serverThreadRef?.environmentId ?? null);
  const environmentThreadRefs = useEnvironmentThreadRefs(serverThreadRef?.environmentId ?? null);
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(shellStatus);
  const draftThread = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftThreadByRef(serverThreadRef) : null,
  );
  // Reached from the sidebar before finalize, the thread still has its draft.
  const serverThreadDraftId = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftIdByRef(serverThreadRef) : null,
  );
  // The ChatView that carried a draft keeps its key through the redirect to its thread, and only
  // until the route leaves that thread, so later visits reuse the shared unkeyed ChatView.
  const [handoffKey, setHandoffKey] = useState<{ threadKey: string; key: string } | null>(null);
  const nextHandoffKey =
    draftId !== null && draftSession === null && draftRedirect
      ? handoffKey?.key === draftId
        ? handoffKey
        : { threadKey: scopedThreadKey(draftRedirect), key: draftId }
      : serverThreadRef && handoffKey?.threadKey === scopedThreadKey(serverThreadRef)
        ? handoffKey
        : serverThreadRef && serverThreadDraftId
          ? { threadKey: scopedThreadKey(serverThreadRef), key: serverThreadDraftId }
          : null;
  if (nextHandoffKey !== handoffKey) {
    setHandoffKey(nextHandoffKey);
  }
  const environmentHasDraftThreads = useComposerDraftStore((store) =>
    serverThreadRef ? store.hasDraftThreadsInEnvironment(serverThreadRef.environmentId) : false,
  );
  // Until the shell lists the thread, its own load (HTTP, then the socket)
  // decides whether it exists. Read only then: once listed, ChatView keeps
  // this stream open and its updates need not re-render the route.
  const unlistedThreadRef =
    target.kind === "server" && serverThreadShell === null && draftThread === null
      ? target.threadRef
      : null;
  const unlistedThreadDetail = useEnvironmentThread(
    unlistedThreadRef?.environmentId ?? null,
    unlistedThreadRef?.threadId ?? null,
  );
  useOpenThreadFamily(serverThreadRef, bootstrapComplete && unlistedThreadRef !== null);
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const unlistedThread = Option.getOrNull(Option.map(unlistedThreadDetail.data, (p) => p.thread));
  const unlistedParentKey =
    unlistedThreadRef === null || unlistedThread === null
      ? null
      : visibilityParentKey(unlistedThreadRef.environmentId, unlistedThread);
  const unlistedParentShell = useQuietThreadShell(
    unlistedParentKey === null ? null : parseThreadKey(unlistedParentKey),
  );
  const hidingAnywhere = useAnyEnvironmentHiding();
  const draftRedirectShell = useQuietThreadShell(draftRedirect ?? null);
  const hiddenByTagFilter = serverThreadRef !== null && hiddenKeys.has(threadKey(serverThreadRef));
  // Cached detail can predate a tag or an archive, so while hiding an off-shell thread opens only
  // as the child of a loaded, visible parent (lineage never changes); anything else stays closed.
  const offShellBlocked =
    hidingAnywhere &&
    unlistedThreadRef !== null &&
    !(
      unlistedParentKey !== null &&
      unlistedParentShell !== null &&
      !hiddenKeys.has(unlistedParentKey)
    );
  const renderState = resolveThreadRouteRenderState({
    bootstrapComplete,
    serverThreadExists: serverThreadShell !== null,
    serverThreadDeleted: serverThreadShell?.deletedAt != null,
    unlistedThreadDetail,
    draftThreadExists: draftThread !== null,
  });
  const environmentHasAnyThreads = environmentThreadRefs.length > 0 || environmentHasDraftThreads;

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- clears pending file drops and navigates the router home once a server thread is confirmed missing
  useEffect(() => {
    if (target.kind !== "server" || !bootstrapComplete || openingRef !== null) {
      return;
    }
    if (renderState === "missing") {
      const { clearPendingFileDropsForThread } = useSidebarPendingFileDropStore.getState();
      clearPendingFileDropsForThread(target.threadRef);
      if (environmentHasAnyThreads && !background) {
        void navigate({ to: "/", replace: true });
      }
    }
  }, [
    background,
    bootstrapComplete,
    environmentHasAnyThreads,
    navigate,
    openingRef,
    renderState,
    target,
  ]);

  const outgoingRef = useRef<HTMLDivElement>(null);
  const opening = openingRef !== null;
  const composerHandleRef = useComposerHandleContext();
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- moves DOM focus off the outgoing conversation and takes its composer away from tools outside it, and gives both back when the choice is undone before anything mounted
  useLayoutEffect(() => {
    if (!opening) return;
    retainThreadOverlaysForThread(null);
    // The app-wide confirmation may ask about the outgoing thread, and would outlive it.
    respondToConfirmDialog(false);
    const composer = composerHandleRef?.current ?? null;
    if (composerHandleRef) composerHandleRef.current = null;
    const focused = document.activeElement;
    const ownsFocus =
      focused instanceof HTMLElement && outgoingRef.current?.contains(focused) === true;
    const row = document.querySelector<HTMLElement>('[data-sidebar-row][aria-current="page"]');
    if (ownsFocus && row) row.focus({ preventScroll: true });
    else if (ownsFocus) focused.blur();
    const editor = outgoingRef.current?.querySelector("[data-chat-composer-thread]");
    threadHandoffStore.setState({ claimedFocus: null });
    const claimFocus = (event: FocusEvent) => {
      threadHandoffStore.setState({
        claimedFocus: isEditableFocused(event.target) ? event.target : null,
      });
    };
    document.addEventListener("focusin", claimFocus);
    return () => {
      document.removeEventListener("focusin", claimFocus);
      queueMicrotask(() => {
        if (editor?.isConnected && composerHandleRef?.current === null) {
          composerHandleRef.current = composer;
        }
        if (ownsFocus && focused.isConnected && document.activeElement === (row ?? document.body)) {
          focused.focus({ preventScroll: true });
        }
      });
    };
  }, [composerHandleRef, opening]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- stops native input at the edge of the outgoing conversation, ahead of the editors and terminals inside it
  useEffect(() => {
    const element = outgoingRef.current;
    if (!element) return;
    const stop = (event: Event) => {
      if (!isThreadOpening()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    for (const type of OUTGOING_INPUT_EVENTS) element.addEventListener(type, stop, true);
    return () => {
      for (const type of OUTGOING_INPUT_EVENTS) element.removeEventListener(type, stop, true);
    };
  }, []);

  let view: React.ReactNode = null;
  let redirect: React.ReactNode = null;
  if (target.kind === "draft") {
    if (
      draftSession &&
      hiddenKeys.has(
        threadKey({ environmentId: draftSession.environmentId, threadId: draftSession.threadId }),
      )
    ) {
      // A draft whose thread is already live and hidden (mid-promotion): never mount it.
      redirect = <Navigate to="/" replace />;
    } else if (draftSession) {
      view = (
        <ChatView
          key={target.draftId}
          draftId={target.draftId}
          environmentId={draftSession.environmentId}
          threadId={draftSession.threadId}
          routeKind="draft"
          forceExpandedMobileComposer
        />
      );
    } else if (draftRedirect && hiddenKeys.has(threadKey(draftRedirect))) {
      // Back to a promoted draft whose thread is now hidden: never mount it.
      redirect = <Navigate to="/" replace />;
    } else if (draftRedirect && hidingAnywhere && draftRedirectShell === null) {
      // While hiding, a thread outside the live list is judged by the server route, unmounted here.
      redirect = (
        <Navigate
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(draftRedirect)}
          replace
        />
      );
    } else if (draftRedirect) {
      // Same slot and key as the server route renders, so the swap keeps this instance.
      view = (
        <ChatView
          key={target.draftId}
          environmentId={draftRedirect.environmentId}
          threadId={draftRedirect.threadId}
          routeKind="server"
        />
      );
      redirect = (
        <Navigate
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(draftRedirect)}
          replace
        />
      );
    } else {
      redirect = <Navigate to="/" replace />;
    }
  } else if (hiddenByTagFilter) {
    redirect = <Navigate to="/" replace />;
  } else if (offShellBlocked) {
    // Before the shell bootstraps, a listed visible thread can still look off-shell.
    if (bootstrapComplete && unlistedThread !== null) redirect = <Navigate to="/" replace />;
  } else if (renderState === "ready" || (renderState === "loading" && serverThreadShell !== null)) {
    view = (
      <ChatView
        key={nextHandoffKey?.key}
        environmentId={target.threadRef.environmentId}
        threadId={target.threadRef.threadId}
        routeKind="server"
      />
    );
  }

  const { history } = useRouter();
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- window listeners ask for the address, which the router changes before the page follows
  useLayoutEffect(
    () => followAddress(() => threadKeyOfPathname(history.location.pathname)),
    [history],
  );

  const drawnKey = view === null ? null : threadRouteTargetKey(target);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- tells notifications which conversation is on screen; a deleted or hidden thread draws none
  useLayoutEffect(() => {
    threadHandoffStore.setState({ presentedKey: drawnKey });
    return () => threadHandoffStore.setState({ presentedKey: null });
  }, [drawnKey]);
  useTypedAhead({ enabled: !background, drawnKey, composerRef: composerHandleRef });

  return (
    <SidebarInset
      className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh"
      inert={inert}
    >
      {/* Hidden content takes no focus and leaves the accessibility tree, as with inert, but inert
          would restyle every element of a conversation that is about to go. */}
      <div
        ref={outgoingRef}
        data-outgoing-conversation={opening || undefined}
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          opening && "[content-visibility:hidden]",
        )}
      >
        <OutgoingConversationCheck value={isThreadOpening}>
          <OutgoingConversation value={opening}>
            <PanelAnimationSuppressionProvider value={panelAnimationsSuppressed}>
              <BackgroundThreadContext value={background}>{view}</BackgroundThreadContext>
            </PanelAnimationSuppressionProvider>
          </OutgoingConversation>
        </OutgoingConversationCheck>
      </div>
      {background || openingRef ? null : redirect}
      {/* Always mounted: a sibling that comes and goes makes Chromium restyle the whole view. */}
      <div className="contents">
        {openingRef ? <OpeningThreadCover threadRef={openingRef} /> : null}
      </div>
    </SidebarInset>
  );
}
