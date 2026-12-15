import type { ScopedThreadRef } from "@weave/contracts";
import { useParams, useRouterState } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { createContext, use, useState, type ReactNode } from "react";
import { selectThreadTileLayout, useRightPanelStore } from "../rightPanelStore";
import { selectContextThread } from "../threadContextSidebar";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { resolveThreadRouteRef } from "../threadRoutes";
import { useToolSidebarStore } from "../toolSidebarStore";
import { resolveSideAreaThread, type DetailsDestination } from "./ToolSidebar.logic";
import type { ViewDraft } from "../views/viewRegistry";
import {
  RegisterThreadDetailsConversation,
  ThreadDetailsConversations,
  ThreadDetailsDestination,
} from "./chat/ThreadDetailsDestination";
import { Button } from "./ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/** The selected thread: the route's, or the side chat in its focused tile. */
export function useSelectedThreadRef(): ScopedThreadRef | null {
  // Selected as ids, which stay equal across renders, so the compiled hook keeps one ref object
  // per thread; a fresh object would re-render every thread view that takes it as a prop.
  const environmentId = useRouterState({
    select: (state) => resolveThreadRouteRef(state.matches.at(-1)?.params ?? {})?.environmentId,
  });
  const threadId = useRouterState({
    select: (state) => resolveThreadRouteRef(state.matches.at(-1)?.params ?? {})?.threadId,
  });
  const owner = environmentId && threadId ? scopeThreadRef(environmentId, threadId) : null;
  const surfaces = useRightPanelStore((state) =>
    owner ? state.byThreadKey[`${owner.environmentId}:${owner.threadId}`]?.surfaces : undefined,
  );
  const layout = useRightPanelStore((state) =>
    owner ? selectThreadTileLayout(state.byThreadKey, owner) : null,
  );
  return selectContextThread(owner, layout, surfaces ?? []);
}

/** The thread the side area's thread views show: a locked thread, else the selected one. */
export function useSideAreaThreadRef(): ScopedThreadRef | null {
  const selected = useSelectedThreadRef();
  const locked = useToolSidebarStore((state) => state.locked);
  return resolveSideAreaThread(locked, selected);
}

type DetailsEntry = DetailsDestination<HTMLElement>;
const RegisterDetails = createContext<(entry: DetailsEntry) => () => void>(() => () => {});
const NO_DETAILS: ReadonlyArray<DetailsEntry> = [];
const NO_CONVERSATIONS: ReadonlyArray<ScopedThreadRef> = [];

/**
 * Lists the hosts that can show a part of a conversation's details card, in the order they get
 * it: tiles first, then the side panel while it is open. Each conversation picks its own thread's.
 */
export function ThreadToolsHost({ children }: { children: ReactNode }) {
  const sideOpen = useToolSidebarStore((state) => state.open);
  const [entries, setEntries] = useState(NO_DETAILS);
  const [register] = useState(() => (entry: DetailsEntry) => {
    setEntries((current) => [...current.filter((other) => other.element !== entry.element), entry]);
    return () => setEntries((current) => current.filter((other) => other !== entry));
  });
  const [conversations, setConversations] = useState(NO_CONVERSATIONS);
  const [registerConversation] = useState(() => (threadRef: ScopedThreadRef) => {
    const entry = { ...threadRef };
    setConversations((current) => [...current, entry]);
    return () => setConversations((current) => current.filter((other) => other !== entry));
  });
  const hosts = [
    ...entries.filter((entry) => entry.host === "tile"),
    ...(sideOpen ? entries.filter((entry) => entry.host === "panel") : []),
  ];
  return (
    <RegisterDetails value={register}>
      <RegisterThreadDetailsConversation value={registerConversation}>
        <ThreadDetailsConversations value={conversations}>
          <ThreadDetailsDestination value={hosts}>{children}</ThreadDetailsDestination>
        </ThreadDetailsConversations>
      </RegisterThreadDetailsConversation>
    </RegisterDetails>
  );
}

/** Registers an element a details part can move into; the returned function removes it. */
export function useRegisterDetails() {
  return use(RegisterDetails);
}

/** The route's draft when no thread is selected, for views that preview a draft. */
export function useRouteDraft(threadRef: ScopedThreadRef | null): ViewDraft | null {
  const { draftId: routeDraftId } = useParams({ strict: false });
  const draftId = routeDraftId === undefined ? undefined : DraftId.make(routeDraftId);
  const session = useComposerDraftStore((store) =>
    threadRef === null && draftId ? store.getDraftSession(draftId) : null,
  );
  return draftId && session
    ? { draftId, threadRef: scopeThreadRef(session.environmentId, session.threadId) }
    : null;
}

/** A button an open tool adds to its heading row. */
export function ToolHeaderButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}
