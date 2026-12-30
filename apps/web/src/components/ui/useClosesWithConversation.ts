import { useContext, useEffect, useRef, type RefObject } from "react";

import { OutgoingConversationCheck, threadHandoffStore } from "../../threadHandoff";

interface ChangeDetails {
  readonly reason: string;
  readonly event: Event;
  readonly cancel: () => void;
}

interface PopupRootProps {
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onOpenChange?: ((open: boolean, details: never) => void) | undefined;
  actionsRef?: RefObject<{ close: () => void; unmount: () => void } | null> | undefined;
}

/**
 * Root props for a popup that closes when its conversation starts being replaced by another
 * thread's. The popup draws outside the conversation, so hiding that would leave it on screen.
 */
export function useClosesWithConversation<Props extends PopupRootProps>(props: Props): Props {
  const isOutgoing = useContext(OutgoingConversationCheck);
  const ownActions = useRef<{ close: () => void; unmount: () => void } | null>(null);
  const actionsRef = props.actionsRef ?? ownActions;
  const { open: controlledOpen, onOpenChange } = props;
  const uncontrolledOpen = useRef(props.defaultOpen ?? false);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- closes through Base UI's imperative actions when the handoff store changes
  useEffect(
    () =>
      threadHandoffStore.subscribe((state, previous) => {
        if (!state.opening || previous.opening || !isOutgoing()) return;
        if (controlledOpen ?? uncontrolledOpen.current) actionsRef.current?.close();
      }),
    [actionsRef, controlledOpen, isOutgoing],
  );
  return {
    ...props,
    actionsRef,
    onOpenChange: (open: boolean, details: never) => {
      // An alert lies above every popup, so a press on it is not one beside the popup.
      const { reason, event, cancel } = details as ChangeDetails;
      if (reason === "outside-press" && event.target instanceof Element)
        if (event.target.closest("[data-incident-size], [data-incident-label]")) return cancel();
      uncontrolledOpen.current = open;
      onOpenChange?.(open, details);
    },
  };
}
