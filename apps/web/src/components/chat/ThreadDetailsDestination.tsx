import { createContext, use, useContext, useEffect } from "react";
import type { ScopedThreadRef } from "@weave/contracts";
import {
  resolveDetailsDestinations,
  type DetailsDestination,
  type DetailsDestinations,
} from "../ToolSidebar.logic";

/** The hosts that can show a part of a details card, in the order they get it. */
export const ThreadDetailsDestination = createContext<
  ReadonlyArray<DetailsDestination<HTMLElement>>
>([]);

/** The threads whose conversation is on screen, so their details card can fill a host. */
export const ThreadDetailsConversations = createContext<ReadonlyArray<ScopedThreadRef>>([]);

/** Adds a conversation on screen; the returned function removes it. */
export const RegisterThreadDetailsConversation = createContext<
  (threadRef: ScopedThreadRef) => () => void
>(() => () => {});

/** Where each part of a thread's details card shows instead of the card, when a view holds it. */
export function useThreadDetailsDestinations(
  threadRef: ScopedThreadRef | null,
): DetailsDestinations<HTMLElement> {
  return resolveDetailsDestinations(useContext(ThreadDetailsDestination), threadRef);
}

/** Marks this thread's conversation as on screen while the caller is mounted. */
export function useThreadDetailsConversation(threadRef: ScopedThreadRef) {
  const register = use(RegisterThreadDetailsConversation);
  const { environmentId, threadId } = threadRef;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- holds this conversation's entry in the host's registry until unmount
  useEffect(() => register({ environmentId, threadId }), [register, environmentId, threadId]);
}
