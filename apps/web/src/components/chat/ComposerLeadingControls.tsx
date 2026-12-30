import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ThreadStructure } from "@weave/client-runtime/state/shell";
import { resolveLatestForkableAssistantItem } from "@weave/client-runtime/state/thread-workflows";
import type { ScopedThreadRef } from "@weave/contracts";
import type { RefObject } from "react";

import type { ComposerLocationHandle } from "./composerLocationActions";
import {
  ComposerConversationMenu,
  type ComposerForkOption,
  type ComposerSideChatOption,
} from "./ComposerConversationMenu";
import { SideChatContextButton } from "./SideChatContextButton";

/** A started thread's controls beside Attach: a side chat's context, and the conversation menu. */
export function ComposerLeadingControls(props: {
  readonly threadRef: ScopedThreadRef;
  readonly isSideChat: boolean;
  readonly showsContextButton: boolean;
  readonly embedded: boolean;
  readonly visibleTurnItems: ThreadStructure["visibleTurnItems"];
  readonly runs: ThreadStructure["runs"];
  readonly location: RefObject<ComposerLocationHandle | null> | null;
  readonly forkDisabledReason: string | null;
  readonly onForkFromRun: ComposerForkOption["onFork"];
  readonly offersSideChat: boolean;
  readonly sideChatDisabledReason: ComposerSideChatOption["disabledReason"];
  readonly onOpenSideChat: () => void;
}) {
  const { threadRef } = props;
  const forkSource = props.isSideChat ? null : resolveLatestForkableAssistantItem(props);
  // A side chat pane has its own Hand off in its header.
  const menuThreadRef = props.embedded ? null : threadRef;
  return (
    <>
      {props.showsContextButton ? (
        <SideChatContextButton threadKey={scopedThreadKey(threadRef)} />
      ) : null}
      <ComposerConversationMenu
        handoffSource={menuThreadRef}
        locationThread={menuThreadRef}
        location={props.location}
        fork={
          forkSource
            ? {
                environmentId: threadRef.environmentId,
                source: forkSource,
                disabledReason: props.forkDisabledReason,
                onFork: props.onForkFromRun,
              }
            : null
        }
        sideChat={
          props.offersSideChat
            ? { disabledReason: props.sideChatDisabledReason, onOpen: props.onOpenSideChat }
            : null
        }
      />
    </>
  );
}
