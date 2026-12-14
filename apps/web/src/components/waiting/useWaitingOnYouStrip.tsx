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
import { ChevronDownIcon, ChevronUpIcon, CloudOffIcon, UserRoundIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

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
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WaitingItemsList } from "./WaitingItemsList";
import { WaitingThreadsList } from "./threadList/WaitingOnYouRow";
import {
  useOfflineMachines,
  useWaitingAttention,
  useWaitingThreadsFrom,
} from "./threadList/waitingOnYou";
import {
  NOTHING_WAITING,
  WAITING_KIND_LABEL,
  decisionCountLabel,
  groupWaitingItems,
  proposalCountLabel,
  trackedAnswerCountLabel,
  nothingToListHere,
  waitingStripCounts,
  waitingStripSummary,
} from "./waitingStrip.logic";
import { openWaitingTile } from "../questions/openThreadQuestions";
import { useAwaitingDecisions } from "../decisions/useAwaitingDecisions";

/**
 * The strip above the composer for what waits on the user, counted in this thread and in every
 * thread; each count opens its own list. It owns the thread's question refresh, since questions
 * change when the waiting items or the latest run move, and keeps the composer's answers in step.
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
  /** The thread's decisions awaiting confirmation, from its shell; absent from older servers. */
  readonly pendingDecisionCount?: number | undefined;
  /** The thread record's proposals awaiting review, from its shell. */
  readonly recordDraftCount?: number | undefined;
  readonly refreshKey: string;
}): ComposerBannerStackItem | null {
  const { threadRef, enabled } = input;
  // Read whenever waiting cards are on, even once nothing waits, as when the agent withdraws the
  // last question: the timeline's cards and the composer's chips still follow the new state.
  const { workspace, refresh } = useThreadQuestionsWorkspace(threadRef, enabled);
  const threadKey = threadRef === null ? "" : scopedThreadKey(threadRef);
  const [openList, setOpenList] = useState<{
    readonly thread: string;
    readonly list: "thread" | "all";
  } | null>(null);
  const threadToggle = useRef<HTMLButtonElement>(null);
  const allToggle = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const saveDraft = useSaveQuestionDraft(threadRef);
  const inComposer = useQuestionsInComposer(threadRef);
  const composerAnswers = useComposerArtifactAnswers(threadRef);
  const decisions = useAwaitingDecisions(threadRef);
  const attention = useWaitingAttention(threadRef);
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
  const {
    decisions: decisionCount,
    thisThread,
    allThreads,
    threads: threadsWaiting,
  } = waitingStripCounts({
    attention,
    pendingDecisionCount: input.pendingDecisionCount,
    listedDecisions: decisions.length,
  });
  const proposals = input.recordDraftCount ?? 0;
  const summary =
    (enabled
      ? waitingStripSummary(input.waiting, input.waitingCounts, input.waitingAnswers?.length)
      : null) ?? (thisThread > 0 || allThreads > 0 ? NOTHING_WAITING : null);
  if (summary === null) return null;
  const open = openList?.thread === threadKey ? openList.list : null;
  // Closing a list hands focus back to its count, so the same key reopens it.
  const close = () => {
    setOpenList(null);
    (open === "all" ? allToggle : threadToggle).current?.focus();
  };
  const toggleList = (list: "thread" | "all") =>
    open === list ? close() : setOpenList({ thread: threadKey, list });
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
  const spoken =
    [
      ...summary.counts.map(
        ({ kind, count }) =>
          `${count} ${count === 1 ? WAITING_KIND_LABEL[kind].one : WAITING_KIND_LABEL[kind].many}`,
      ),
      ...(decisionCount > 0 ? [decisionCountLabel(decisionCount)] : []),
      ...(proposals > 0 ? [proposalCountLabel(proposals)] : []),
      ...(summary.answersToRead ? [trackedAnswerCountLabel(summary.answersToRead, "to read")] : []),
      ...(summary.owedAnswers ? [trackedAnswerCountLabel(summary.owedAnswers, "owed")] : []),
      ...(summary.discussing > 0 ? [`${summary.discussing} discussing`] : []),
    ].join(", ") || "nothing waiting";
  return {
    id: "thread-waiting",
    variant: "default",
    icon: <UserRoundIcon />,
    interactiveTitle: true,
    title: (
      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
        <span className="shrink-0">Waiting</span>
        <CountToggle
          toggleRef={threadToggle}
          label="This thread"
          count={thisThread}
          open={open === "thread"}
          spoken={spoken}
          onToggle={() => toggleList("thread")}
        />
        <AllThreadsToggle
          toggleRef={allToggle}
          count={allThreads}
          threads={threadsWaiting}
          open={open === "all"}
          onToggle={() => toggleList("all")}
        />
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
      </span>
    ),
    ...(open === "thread"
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
          children: nothingToListHere(thisThread, summary) ? (
            <p className="px-2 pb-1 text-xs text-muted-foreground">
              Nothing in this thread waits on you.
            </p>
          ) : (
            <WaitingItemsList
              threadRef={threadRef}
              groups={enabled ? groupWaitingItems(input.waiting) : []}
              workspace={workspace ?? null}
              unlisted={summary.unlisted}
              hasQuestions={summary.hasQuestions}
              answerRows={enabled ? input.waitingAnswers : undefined}
              decisions={decisions}
              decisionCount={decisionCount}
              proposals={proposals}
            />
          ),
          // Escape from a row or a header control closes the list and returns to the toggle.
          onEscape: close,
        }
      : open === "all"
        ? {
            children: <AllWaitingThreads threadRef={threadRef} onDone={() => setOpenList(null)} />,
            onEscape: close,
          }
        : {}),
  };
}

function CountToggle({
  toggleRef,
  label,
  count,
  open,
  spoken,
  marker,
  onToggle,
}: {
  readonly toggleRef: RefObject<HTMLButtonElement | null>;
  readonly label: string;
  readonly count: number;
  readonly open: boolean;
  /** What the count is made of, for screen readers. */
  readonly spoken: string;
  /** Shown after the count, such as a note that it may be out of date. */
  readonly marker?: ReactNode;
  readonly onToggle: () => void;
}) {
  const Chevron = open ? ChevronDownIcon : ChevronUpIcon;
  return (
    <button
      ref={toggleRef}
      type="button"
      aria-expanded={open}
      aria-label={`${open ? "Hide" : "Show"} Waiting in ${label.toLowerCase()}: ${spoken}`}
      onClick={onToggle}
      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm px-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-expanded:text-foreground"
    >
      <span>{label}</span>
      <span className="font-medium text-foreground tabular-nums">{count}</span>
      {marker}
      <Chevron aria-hidden className="size-3.5" />
    </button>
  );
}

/**
 * Every thread's count. Counts come from the shells this client holds, so while a machine is
 * offline its threads' numbers are the last ones it sent, and the count says so.
 */
function AllThreadsToggle({
  toggleRef,
  count,
  threads,
  open,
  onToggle,
}: {
  readonly toggleRef: RefObject<HTMLButtonElement | null>;
  readonly count: number;
  readonly threads: number;
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  const stale = useStaleCountNote();
  const spoken =
    count === 0
      ? "nothing waiting"
      : `${count} waiting in ${threads} ${threads === 1 ? "thread" : "threads"}`;
  return (
    <CountToggle
      toggleRef={toggleRef}
      label="All threads"
      count={count}
      open={open}
      spoken={stale === null ? spoken : `${spoken}. ${stale}`}
      marker={
        stale === null ? null : (
          <Tooltip>
            <TooltipTrigger render={<span />}>
              <CloudOffIcon aria-hidden className="size-3.5" />
            </TooltipTrigger>
            <TooltipPopup side="top">{stale}</TooltipPopup>
          </Tooltip>
        )
      }
      onToggle={onToggle}
    />
  );
}

/** Says which offline machines' threads count from the last numbers they sent, else null. */
function useStaleCountNote(): string | null {
  const offline = useOfflineMachines();
  return offline.length === 0 ? null : `Last known counts from ${offline.join(", ")}, offline now`;
}

function AllWaitingThreads({
  threadRef,
  onDone,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onDone: () => void;
}): ReactNode {
  const threads = useWaitingThreadsFrom(threadRef);
  const stale = useStaleCountNote();
  return (
    <div className="max-h-[min(18rem,40vh)] overflow-y-auto">
      {threads.waiting.length === 0 && threads.onAgent.length === 0 ? (
        <p className="px-2 pb-1 text-xs text-muted-foreground">
          Nothing waits on you in any thread.
        </p>
      ) : (
        <WaitingThreadsList threads={threads} onDone={onDone} />
      )}
      {stale === null ? null : (
        <p className="flex items-center gap-1 px-2 pb-1 text-xs text-muted-foreground">
          <CloudOffIcon aria-hidden className="size-3.5 shrink-0" />
          {stale}.
        </p>
      )}
    </div>
  );
}
