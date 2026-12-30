import {
  AuthOrchestrationOperateScope,
  type AssistantCitation,
  isProviderNativeSubagentThread,
  type ScopedThreadRef,
} from "@weave/contracts";

import {
  collectAssistantCitations,
  serializeAssistantCitation,
} from "@weave/shared/assistantCitations";

import { formatAssistantCitationForComposer } from "../../composer-logic";
import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { toastManager } from "../ui/toast";
import { useQueuedRunEditTarget } from "./useQueuedRunEdit";

/**
 * Adds a quote to the message box of `threadRef`'s thread, for the user to send. False when it
 * cannot, which a notice explains.
 */
export function useQuoteIntoThread(
  threadRef: ScopedThreadRef | null,
  draftTarget: ComposerThreadTarget | null = threadRef,
): (citation: AssistantCitation) => boolean {
  const canSend = useEnvironmentScope(
    threadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const shell = useQuietThreadShell(threadRef);
  // While a queued message is being edited, the message box shows that edit's draft.
  const target = useQueuedRunEditTarget(threadRef) ?? draftTarget;
  return (citation) => {
    const refusal =
      target === null || (shell !== null && isProviderNativeSubagentThread(shell.source))
        ? "This thread has no message box."
        : canSend
          ? // The agent never gets a quote that cannot be read back, so none is added.
            collectAssistantCitations(serializeAssistantCitation(citation)).length === 1
            ? null
            : "This passage cannot be quoted."
          : "This connection can read this thread but not send to it.";
    if (refusal !== null || target === null) {
      toastManager.add({ type: "warning", title: "Not quoted", description: refusal });
      return false;
    }
    const store = useComposerDraftStore.getState();
    const prompt = store.getComposerDraft(target)?.prompt ?? "";
    const gap = prompt === "" || /\s$/.test(prompt) ? "" : " ";
    store.setPrompt(target, `${prompt}${gap}${formatAssistantCitationForComposer(citation)}`);
    return true;
  };
}
