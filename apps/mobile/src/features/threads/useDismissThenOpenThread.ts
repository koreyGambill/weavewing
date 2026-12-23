import { useNavigation } from "@react-navigation/native";
import type { ScopedThreadRef } from "@weave/contracts";
import { use, useEffect, useRef, useState } from "react";

import { isAppActive, subscribeAppState } from "../../lib/appState";
import { createInboxDismissal } from "../inbox/inboxDismissal";
import { requestThreadQuestion } from "./questions/requestedThreadQuestion";
import { ThreadHostRouteFocus } from "./thread-host-route-focus";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

/**
 * Opens a thread from a sheet only after the sheet has dismissed, so the thread never opens
 * underneath it. Leaving the screen before then cancels the open, and a second open while one
 * is pending does nothing. With a question id the thread opens on that question. Pass `open` to the sheet and call `onSheetClose` from its dismissal.
 */
export function useDismissThenOpenThread(
  onClose: () => void,
  canOpenThread?: (target: ScopedThreadRef) => boolean,
) {
  const navigation = useNavigation();
  const routeFocus = use(ThreadHostRouteFocus) ?? navigation;
  const openLinkedThread = useOpenLinkedThread();
  const [open, setOpen] = useState(true);
  const pending = useRef<{
    target: ScopedThreadRef;
    questionId: string | undefined;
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
    ) {
      if (link.questionId !== undefined) requestThreadQuestion(link.target, link.questionId);
      openLinkedThread(link.target);
    }
  };
  return {
    open,
    openThread: (target: ScopedThreadRef, questionId?: string) => {
      if (
        pending.current ||
        !routeFocus.isFocused() ||
        !isAppActive() ||
        canOpenThread?.(target) === false
      ) {
        return;
      }
      pending.current = { target, questionId, cancelled: false };
      setOpen(false);
      dismissal.arm(finish);
    },
    onSheetClose: () => dismissal.complete(finish),
  };
}
