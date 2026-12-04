import {
  alternateComposerDispatchAction,
  type ActiveTurnComposerAction,
} from "@t3tools/client-runtime/state/composer-dispatch";

import type { ProviderFollowUpBehavior } from "../../lib/followUpBehavior";

export interface ComposerSendPresentation {
  readonly label: string;
  readonly icon:
    | "arrow.up"
    | "tray.and.arrow.up"
    | "checkmark"
    | "list.number"
    | "arrow.turn.left.up";
  readonly action: ActiveTurnComposerAction | null;
  readonly alternate: ActiveTurnComposerAction | null;
  readonly offersFollowUpChoice: boolean;
}

/** The composer's prompt: a send waiting for a provider switch says so before an approval's. */
export function composerPlaceholder(input: {
  readonly waitPlaceholder: string | null;
  readonly approval: { readonly supportsFeedback?: boolean | undefined } | null | undefined;
}): string {
  if (input.waitPlaceholder !== null) return input.waitPlaceholder;
  if (!input.approval) return "Ask anything";
  return input.approval.supportsFeedback
    ? "Send feedback to decline this request"
    : "Send a message to decline and redirect the agent";
}

const ACTION_LABEL: Record<ActiveTurnComposerAction, string> = {
  queue: "Queue",
  steer: "Steer",
  restart: "Restart",
};

export function resolveComposerSendPresentation(input: {
  readonly editingQueuedMessage: boolean;
  readonly running: boolean;
  readonly canSteer: boolean;
  readonly startsOwnTurn?: boolean;
  readonly followUpBehavior: ProviderFollowUpBehavior;
  readonly deliveryDeferred: boolean;
}): ComposerSendPresentation {
  if (input.editingQueuedMessage) {
    return {
      label: "Update queued message",
      icon: "checkmark",
      action: null,
      alternate: null,
      offersFollowUpChoice: false,
    };
  }
  if (!input.running) {
    return {
      label: input.deliveryDeferred ? "Queue" : "Send",
      icon: input.deliveryDeferred ? "tray.and.arrow.up" : "arrow.up",
      action: null,
      alternate: null,
      offersFollowUpChoice: false,
    };
  }
  const canSteer = input.canSteer && !input.startsOwnTurn;
  const action: ActiveTurnComposerAction = canSteer ? input.followUpBehavior : "queue";
  const alternate = alternateComposerDispatchAction(action);
  return {
    label: ACTION_LABEL[action],
    icon: action === "steer" ? "arrow.turn.left.up" : "list.number",
    action,
    alternate: canSteer ? alternate : null,
    offersFollowUpChoice: canSteer,
  };
}
