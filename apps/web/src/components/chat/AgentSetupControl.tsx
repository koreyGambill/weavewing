import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";
import { useNavigate } from "@tanstack/react-router";
import { CircleAlertIcon } from "lucide-react";

import {
  composerDraftHasUserContent,
  type DraftId,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { ComposerControl } from "./ComposerControl";

/** Stands in for the model picker and opens the Welcome page's agents for this computer. */
export function AgentSetupControl(props: {
  environmentId: EnvironmentId;
  hint: string;
  /** Whose message box this is in. */
  draftTarget: ScopedThreadRef | DraftId;
}) {
  const navigate = useNavigate();
  const { draftTarget } = props;
  const openSetup = () => {
    const draft = useComposerDraftStore.getState().getComposerDraft(draftTarget);
    const message = typeof draftTarget === "string" ? draftTarget : scopedThreadKey(draftTarget);
    void navigate({
      to: "/welcome",
      // Setup ends where a message is waiting.
      search: composerDraftHasUserContent(draft) ? { message } : {},
      hash: `agents:${props.environmentId}`,
    });
  };
  return (
    <ComposerControl
      type="button"
      onClick={openSetup}
      data-chat-provider-unavailable="true"
      className="shrink-0"
    >
      <CircleAlertIcon className="size-4" />
      {props.hint.startsWith("Sign in") ? "Sign in" : "Set up an agent"}
    </ComposerControl>
  );
}
