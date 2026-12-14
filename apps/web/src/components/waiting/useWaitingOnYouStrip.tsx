import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { threadQuestionHasDraft } from "@weave/client-runtime/state/thread-questions";
import type {
  EnvironmentId,
  ScopedThreadRef,
  WaitingCounts,
  TrackedAnswerWaitingRow,
  WaitingItemSummary,
} from "@weave/contracts";
import { ChevronDownIcon, ChevronUpIcon, UserRoundIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useComposerArtifactAnswers } from "../../composerDraftStore";
import { useWorkspaceMutationRefresh } from "../../hooks/useWorkspaceMutationRefresh";
import { serverEnvironment } from "../../state/server";
import { useSaveQuestionDraft, useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import { removeWaitingItemDiscusses, syncWaitingItemDiscusses } from "./waitingItemComposer";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import {
  addDraftedAnswersToComposer,
  removeQuestionRecordsFromComposer,
  syncQuestionAnswersInComposer,
  useQuestionsInComposer,
} from "../questions/questionComposer";
import { questionDraftWriter } from "../questions/questionDraftWriter";
import { reconcileQuestionNoteImages } from "../questions/questionNoteImages";
import { Button } from "../ui/button";
import { WaitingItemsList } from "./WaitingItemsList";
import { WaitingAnswerIcon, WaitingDecisionIcon, WAITING_KIND_ICON } from "./waitingKindIcon";
import {
  NOTHING_WAITING,
  WAITING_KIND_LABEL,
  decisionCountLabel,
  groupWaitingItems,
  trackedAnswerCountLabel,
  waitingStripSummary,
} from "./waitingStrip.logic";
import { openWaitingTile } from "../questions/openThreadQuestions";
import { useAwaitingDecisions } from "../decisions/useAwaitingDecisions";

/**
 * The one strip above the composer for what waits on the user: questions, landed changes to
 * check, tasks and decisions to confirm. Collapsed it counts each kind; expanded it lists them with each kind's
 * one-click answer. It owns the thread's question refresh, since the waiting items or the latest
 * run moving is when questions change, and keeps the composer's answers in step with them.
 */
export function useWaitingOnYouStrip(input: {
  readonly threadRef: ScopedThreadRef | null;
  /** The chat's environment, whose waiting-cards setting governs the composer's chips. */
  readonly environmentId: EnvironmentId;
  /** Whether the thread's mirrored waiting items show; its decisions to confirm always do. */
  readonly enabled: boolean;
  readonly waiting: ReadonlyArray<WaitingItemSummary> | undefined;
  readonly waitingCounts: WaitingCounts | undefined;
  readonly waitingAnswers?: ReadonlyArray<TrackedAnswerWaitingRow> | undefined;
  readonly refreshKey: string;
}): ComposerBannerStackItem | null {
  const { threadRef, enabled } = input;
  // Read whenever waiting cards are on, even once nothing waits, as when the agent withdraws the
  // last question: the timeline's cards and the composer's chips still follow the new state.
  const { workspace, refresh } = useThreadQuestionsWorkspace(threadRef, enabled);
  const threadKey = threadRef === null ? "" : scopedThreadKey(threadRef);
  const [openForThread, setOpenForThread] = useState<string | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const saveDraft = useSaveQuestionDraft(threadRef);
  const inComposer = useQuestionsInComposer(threadRef);
  const composerAnswers = useComposerArtifactAnswers(threadRef);
  const decisions = useAwaitingDecisions(threadRef);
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
  const summary =
    (enabled
      ? waitingStripSummary(input.waiting, input.waitingCounts, input.waitingAnswers?.length)
      : null) ?? (decisions.length > 0 ? NOTHING_WAITING : null);
  if (summary === null) return null;
  const open = openForThread === threadKey;
  // Closing the list hands focus back to the strip, so the same key reopens it.
  const close = () => {
    setOpenForThread(null);
    toggle.current?.focus();
  };
  const toAdd =
    workspace?.questions.filter(
      (question) => threadQuestionHasDraft(question) && !inComposer.has(question.id),
    ).length ?? 0;
  const addDrafted = async () => {
    setAdding(true);
    await addDraftedAnswersToComposer({
      threadRef,
      workspace: workspace ?? null,
      writer: questionDraftWriter(threadKey),
      saveDraft,
    });
    setAdding(false);
  };
  const spoken = [
    ...summary.counts.map(
      ({ kind, count }) =>
        `${count} ${count === 1 ? WAITING_KIND_LABEL[kind].one : WAITING_KIND_LABEL[kind].many}`,
    ),
    ...(decisions.length > 0 ? [decisionCountLabel(decisions.length)] : []),
    ...(summary.answersToRead ? [trackedAnswerCountLabel(summary.answersToRead, "to read")] : []),
    ...(summary.owedAnswers ? [trackedAnswerCountLabel(summary.owedAnswers, "owed")] : []),
    ...(summary.discussing > 0 ? [`${summary.discussing} discussing`] : []),
  ].join(", ");
  return {
    id: "thread-waiting",
    variant: "default",
    icon: <UserRoundIcon />,
    title: (
      <button
        ref={toggle}
        type="button"
        aria-expanded={open}
        aria-label={`${open ? "Hide" : "Show"} Waiting: ${spoken}`}
        onClick={() => (open ? close() : setOpenForThread(threadKey))}
        className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="shrink-0">Waiting</span>
        {summary.counts.map(({ kind, count }) => {
          const Icon = WAITING_KIND_ICON[kind];
          return (
            <span
              key={kind}
              className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground tabular-nums"
            >
              <Icon aria-hidden className="size-3.5" />
              {count}
            </span>
          );
        })}
        {decisions.length > 0 ? (
          <span className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground tabular-nums">
            <WaitingDecisionIcon aria-hidden="true" className="size-3.5" />
            {decisions.length}
          </span>
        ) : null}
        {summary.answersToRead ? (
          <span className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground tabular-nums">
            <WaitingAnswerIcon aria-hidden="true" className="size-3.5" />
            {summary.answersToRead}
          </span>
        ) : null}
        {summary.owedAnswers ? (
          <span className="truncate text-muted-foreground">
            · {summary.owedAnswers}{" "}
            <span className="hidden @min-[37.5rem]:inline">
              {summary.owedAnswers === 1 ? "answer " : "answers "}
            </span>
            owed
          </span>
        ) : null}
        {summary.discussing > 0 ? (
          <span className="truncate text-muted-foreground">· {summary.discussing} discussing</span>
        ) : null}
        {open ? (
          <ChevronDownIcon className="size-3.5 shrink-0" />
        ) : (
          <ChevronUpIcon className="size-3.5 shrink-0" />
        )}
      </button>
    ),
    ...(open
      ? {
          actions: (
            <>
              {toAdd > 0 ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={adding}
                  onClick={() => void addDrafted()}
                >
                  Answer all drafted
                </Button>
              ) : null}
              {summary.hasQuestions ? (
                <Button size="xs" variant="outline" onClick={() => openWaitingTile(threadRef)}>
                  Open panel
                </Button>
              ) : null}
            </>
          ),
          children: (
            <WaitingItemsList
              threadRef={threadRef}
              groups={enabled ? groupWaitingItems(input.waiting) : []}
              workspace={workspace ?? null}
              unlisted={summary.unlisted}
              hasQuestions={summary.hasQuestions}
              answerRows={enabled ? input.waitingAnswers : undefined}
              decisions={decisions}
            />
          ),
          // Escape from a row or a header control closes the list and returns to the toggle.
          onEscape: close,
        }
      : {}),
  };
}
