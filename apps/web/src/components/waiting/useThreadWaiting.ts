import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import type {
  EnvironmentId,
  ScopedThreadRef,
  ThreadWorkspace,
  TrackedAnswerWaitingRow,
  WaitingCounts,
  WaitingItemSummary,
} from "@weave/contracts";
import { useEffect } from "react";

import { useComposerArtifactAnswers } from "../../composerDraftStore";
import { useWorkspaceMutationRefresh } from "../../hooks/useWorkspaceMutationRefresh";
import { serverEnvironment } from "../../state/server";
import { useSaveQuestionDraft, useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import {
  removeQuestionRecordsFromComposer,
  syncQuestionAnswersInComposer,
} from "../questions/questionComposer";
import { questionDraftWriter } from "../questions/questionDraftWriter";
import { settleSentAnswers } from "../questions/sentAnswers";
import { reconcileQuestionNoteImages } from "../questions/questionNoteImages";
import { removeWaitingItemDiscusses, syncWaitingItemDiscusses } from "./waitingItemComposer";
import {
  groupWaitingItems,
  waitingStripSummary,
  type WaitingStripSummary,
} from "./waitingStrip.logic";

/** What waits on the user in one thread, for the buttons above its composer. */
export interface ThreadWaiting {
  readonly threadRef: ScopedThreadRef;
  readonly workspace: ThreadWorkspace | null;
  /** Null when waiting cards are off or no question, task or answer waits here. */
  readonly summary: WaitingStripSummary | null;
  readonly groups: ReturnType<typeof groupWaitingItems>;
  readonly answerRows: ReadonlyArray<TrackedAnswerWaitingRow> | undefined;
}

/**
 * The current thread's waiting items. It owns the thread's question refresh, since questions
 * change when the waiting items or the latest run move, and keeps the composer's answers in step.
 */
export function useThreadWaiting(input: {
  readonly threadRef: ScopedThreadRef | null;
  /** The chat's environment, whose waiting-cards setting governs the composer's chips. */
  readonly environmentId: EnvironmentId;
  /** Whether the thread's mirrored waiting items show. */
  readonly enabled: boolean;
  readonly waiting: ReadonlyArray<WaitingItemSummary> | undefined;
  readonly waitingCounts: WaitingCounts | undefined;
  readonly waitingAnswers?: ReadonlyArray<TrackedAnswerWaitingRow> | undefined;
  readonly refreshKey: string;
}): ThreadWaiting | null {
  const { threadRef, enabled } = input;
  // Read whenever waiting cards are on, even once nothing waits, as when the agent withdraws the
  // last question: the timeline's cards and the composer's chips still follow the new state.
  const { workspace, refresh } = useThreadQuestionsWorkspace(threadRef, enabled);
  const saveDraft = useSaveQuestionDraft(threadRef);
  const composerAnswers = useComposerArtifactAnswers(threadRef);
  useWorkspaceMutationRefresh({
    enabled: enabled && threadRef !== null,
    mutationId: input.refreshKey,
    refresh,
    resourceKey:
      threadRef === null ? "" : `${threadRef.environmentId}:${threadRef.threadId}:questions`,
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the composer's answer chips and the cards' pasted images live in the persisted draft store, so they follow server-side question changes and each other: a closed, sent or cleared question drops its chip, a newer draft updates it, and a question's notes, held images and chip images are kept in agreement
  useEffect(() => {
    if (threadRef === null || workspace == null) return;
    syncQuestionAnswersInComposer(threadRef, workspace);
    syncWaitingItemDiscusses(threadRef, workspace);
    settleSentAnswers(threadRef, workspace);
    reconcileQuestionNoteImages({
      threadRef,
      questions: workspace.questions,
      chips: composerAnswers,
      writer: questionDraftWriter(scopedThreadKey(threadRef)),
      saveDraft,
    });
  }, [threadRef, workspace, composerAnswers, saveDraft]);
  // Null while settings load, so only a setting known to be off clears the chips.
  const cardsEnabled = useAtomValue(
    serverEnvironment.settingsValueAtom(input.environmentId),
  )?.waitingCardsEnabled;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- question chips persist in the draft store across a settings change; turning waiting cards off takes them out so they never send
  useEffect(() => {
    if (threadRef === null || cardsEnabled !== false) return;
    removeQuestionRecordsFromComposer(threadRef);
    removeWaitingItemDiscusses(threadRef);
  }, [threadRef, cardsEnabled]);
  if (threadRef === null) return null;
  return {
    threadRef,
    workspace: workspace ?? null,
    summary: enabled
      ? waitingStripSummary(input.waiting, input.waitingCounts, input.waitingAnswers?.length)
      : null,
    groups: enabled ? groupWaitingItems(input.waiting) : [],
    answerRows: enabled ? input.waitingAnswers : undefined,
  };
}
