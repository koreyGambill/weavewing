import {
  AuthOrchestrationOperateScope,
  COMPOSER_CONTEXT_PAGE_ANSWER_TEXT_MAX_CHARS,
  isProviderNativeSubagentThread,
  type ScopedThreadRef,
} from "@weave/contracts";

import { useComposerDraftStore } from "../../composerDraftStore";
import { pageAnswerContextRecord } from "../../lib/composerContextRecords";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { toastManager } from "../ui/toast";

/** A page's `weave.answer` call after the host read it: its text, or why it has none. */
export type PageAnswerRequest =
  | { readonly text: string }
  | { readonly rejected: "empty" | "too-long" | "too-soon" };

/** Stages a page answer; resolves to null once it is in the composer, or the reason it is not. */
export type StagePageAnswer = (request: PageAnswerRequest) => string | null;

/**
 * Puts a page's answer in its thread's composer for the user to send, replacing that page's
 * last answer. Returns whether the composer now holds it.
 */
function addPageAnswerToComposer(
  threadRef: ScopedThreadRef,
  page: { readonly attachmentId: string; readonly title: string },
  text: string,
): boolean {
  const record = pageAnswerContextRecord({
    pageAttachmentId: page.attachmentId,
    title: page.title,
    text,
  });
  const store = useComposerDraftStore.getState();
  const others = (store.getComposerDraft(threadRef)?.pageAnswers ?? []).filter(
    (entry) => entry.contextId !== record.contextId,
  );
  store.setPageAnswers(threadRef, [...others, record]);
  return (
    store
      .getComposerDraft(threadRef)
      ?.pageAnswers.some((entry) => entry.contextId === record.contextId && entry.text === text) ??
    false
  );
}

function refuse(title: string, description: string): string {
  toastManager.add({ type: "error", title, description });
  return description;
}

/**
 * How a page shown in `threadRef` hands its answer to that thread's composer. Staging needs the
 * permission the composer's Send needs, and a thread that has a composer. Undefined without a
 * thread, so the page hears that answers are not available there.
 */
export function useStagePageAnswer(
  threadRef: ScopedThreadRef | undefined,
  page: { readonly attachmentId: string; readonly title: string },
): StagePageAnswer | undefined {
  const canSend = useEnvironmentScope(
    threadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const shell = useQuietThreadShell(threadRef ?? null);
  if (threadRef === undefined) return undefined;
  return (request) => {
    const notAdded = "Not added to the composer";
    if ("rejected" in request) {
      switch (request.rejected) {
        case "too-long":
          return refuse(
            notAdded,
            `The page's answer is over ${COMPOSER_CONTEXT_PAGE_ANSWER_TEXT_MAX_CHARS.toLocaleString("en-US")} characters.`,
          );
        case "too-soon":
          return refuse(notAdded, "Wait a second before choosing again.");
        case "empty":
          return refuse(notAdded, "The page's answer is empty.");
      }
    }
    if (!canSend)
      return refuse(notAdded, "This connection can read this thread but not send to it.");
    if (shell !== null && isProviderNativeSubagentThread(shell.source))
      return refuse(notAdded, "This thread is a provider subagent and has no composer.");
    if (!addPageAnswerToComposer(threadRef, page, request.text))
      return refuse(notAdded, "This thread's composer could not take it. Try again.");
    toastManager.add({
      type: "success",
      title: "Page answer in the composer",
      description: "It goes with your next message.",
    });
    return null;
  };
}
