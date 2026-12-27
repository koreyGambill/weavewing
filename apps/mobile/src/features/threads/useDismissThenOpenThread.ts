import { useNavigation } from "@react-navigation/native";
import type { ScopedThreadRef } from "@weave/contracts";
import { use, useEffect, useRef, useState } from "react";

import { isAppActive, subscribeAppState } from "../../lib/appState";
import { createInboxDismissal } from "../inbox/inboxDismissal";
import { requestThreadAsk, type ThreadAskTarget } from "./requestedThreadAsk";
import { ThreadHostRouteFocus } from "./thread-host-route-focus";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

/** Opens a thread, and with an ask, opens it on that question, task or approval. */
export function useOpenThreadAt() {
  const openLinkedThread = useOpenLinkedThread();
  return (target: ScopedThreadRef, ask: ThreadAskTarget | undefined) => {
    const onTop = openLinkedThread(target);
    if (ask !== undefined)
      requestThreadAsk(
        target,
        ask.kind === "questions" && !onTop ? { ...ask, returnTo: null } : ask,
      );
  };
}

/**
 * Opens a thread from a sheet only after the sheet has dismissed, so the thread never opens
 * underneath it. Leaving the screen before then cancels the open, and a second open while one
 * is pending does nothing. With an ask the thread opens on that question or approval. Pass `open`
 * to the sheet and call `onSheetClose` from its dismissal.
 */
export function useDismissThenOpenThread(
  onClose: () => void,
  canOpenThread?: (target: ScopedThreadRef) => boolean,
) {
  const navigation = useNavigation();
  const routeFocus = use(ThreadHostRouteFocus) ?? navigation;
  const openThreadAt = useOpenThreadAt();
  const [open, setOpen] = useState(true);
  const pending = useRef<{
    target: ScopedThreadRef;
    ask: ThreadAskTarget | undefined;
    cancelled: boolean;
  } | null>(null);
  const [dismissal] = useState(createInboxDismissal);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- native blur can supersede a pending dismissal
  useEffect(() => {
    const cancel = () => {
      if (pending.current) pending.current.cancelled = true;
    };
    const unsubscribe = routeFocus.addListener("blur", cancel);
    const unsubscribeAppState = subscribeAppState(() => {
      if (!isAppActive()) cancel();
    });
    return () => {
      unsubscribe();
      unsubscribeAppState();
      cancel();
      dismissal.dispose();
    };
  }, [dismissal, routeFocus]);
  const finish = () => {
    const link = pending.current;
    onClose();
    if (
      link &&
      !link.cancelled &&
      routeFocus.isFocused() &&
      isAppActive() &&
      canOpenThread?.(link.target) !== false
    )
      openThreadAt(link.target, link.ask);
  };
  return {
    open,
    openThread: (target: ScopedThreadRef, ask?: ThreadAskTarget) => {
      if (
        pending.current ||
        !routeFocus.isFocused() ||
        !isAppActive() ||
        canOpenThread?.(target) === false
      ) {
        return;
      }
      pending.current = { target, ask, cancelled: false };
      setOpen(false);
      dismissal.arm(finish);
    },
    onSheetClose: () => dismissal.complete(finish),
  };
}
