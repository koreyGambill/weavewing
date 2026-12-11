import {
  AuthOrchestrationOperateScope,
  COMPOSER_CONTEXT_PAGE_ANSWER_TEXT_MAX_CHARS,
  isProviderNativeSubagentThread,
  type ScopedThreadRef,
} from "@weave/contracts";

import { pageAnswerBelongsToThread } from "@weave/shared/attachmentIds";
import { createContext, use } from "react";

import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import { pageAnswerContextRecord } from "../../lib/composerContextRecords";
import { randomUUID } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { toastManager } from "../ui/toast";
import { useQueuedRunEditTarget } from "./useQueuedRunEdit";

/**
 * True where pages render beside their thread's composer, so the answer's chip appearing there is
 * the feedback and no toast is raised.
 */
export const PageAnswerComposerInView = createContext(false);

/** A page's `weave.answer` call after the host read it: its text, or why it has none. */
export type PageAnswerRequest =
  | { readonly text: string }
  | { readonly rejected: "empty" | "too-long" };

/** Stages a page answer; resolves to null once it is in the composer, or the reason it is not. */
export type StagePageAnswer = (request: PageAnswerRequest) => string | null;

/** Adds a page's answer to the draft its thread's composer shows, for the user to send. */
function addPageAnswerToComposer(
  threadRef: ComposerThreadTarget,
  page: { readonly attachmentId: string; readonly title: string },
  text: string,
): boolean {
  const record = pageAnswerContextRecord({
    answerId: randomUUID(),
    pageAttachmentId: page.attachmentId,
    title: page.title,
    text,
  });
  const store = useComposerDraftStore.getState();
  store.setPageAnswers(threadRef, [
    ...(store.getComposerDraft(threadRef)?.pageAnswers ?? []),
    record,
  ]);
  return (
    store
      .getComposerDraft(threadRef)
      ?.pageAnswers.some((entry) => entry.contextId === record.contextId) ?? false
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
  // While a queued message is being edited, the composer shows that edit's draft.
  const queuedEditTarget = useQueuedRunEditTarget(threadRef ?? null);
  const composerInView = use(PageAnswerComposerInView);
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
        case "empty":
          return refuse(notAdded, "The page's answer is empty.");
      }
    }
    // A fork shows its parent's pages, whose answers the server would drop from this thread.
    if (!pageAnswerBelongsToThread(page.attachmentId, threadRef.threadId))
      return refuse(notAdded, "This page came from another thread, so its answers go there.");
    if (!canSend)
      return refuse(notAdded, "This connection can read this thread but not send to it.");
    if (shell !== null && isProviderNativeSubagentThread(shell.source))
      return refuse(notAdded, "This thread is a provider subagent and has no composer.");
    if (!addPageAnswerToComposer(queuedEditTarget ?? threadRef, page, request.text))
      return refuse(notAdded, "This thread's composer could not take it. Try again.");
    if (composerInView) return null;
    // One toast per thread, replaced by each answer, so several picks never stack.
    toastManager.add({
      id: `page-answer:${threadRef.environmentId}:${threadRef.threadId}`,
      type: "success",
      title: "Page answer in the composer",
      description: "It goes with your next message.",
    });
    return null;
  };
}
