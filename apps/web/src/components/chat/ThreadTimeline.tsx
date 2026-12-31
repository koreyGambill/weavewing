import { scopedThreadKey } from "@weave/client-runtime/environment";
import type {
  MessageId,
  OrchestrationV2ThreadShell,
  RunId,
  ScopedThreadRef,
} from "@weave/contracts";
import { type ComponentProps, type ReactNode, useLayoutEffect } from "react";
import { useKeptWhileEqual } from "../../hooks/useKeptWhileEqual";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import { useTimelineVisibleTurnItems } from "../../state/entities";
import {
  peekRememberedThreadTimeline,
  placeSideChats,
  rememberReadyThreadTimeline,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import { useThreadWaitingQuestionIds } from "../../state/entities";
import {
  withQuestionDismissals,
  type QuestionDismissal,
} from "@weave/client-runtime/state/question-dismissals";
import {
  localQuestionAnswers,
  submittedCorrectionRefs,
  withUnplacedQuestionCards,
} from "../questions/questionPlacement.logic";
import { useMountedTrackedAnswerTimeline, useThreadTrackedAsks } from "../../state/threads";
import { withUnplacedAnswerCards } from "../answers/answerPlacement.logic";
import { MessagesTimeline } from "./MessagesTimeline";
import { PageAnswerComposerInView } from "./pageAnswerComposer";

const NO_SIDE_CHATS: ReadonlyArray<OrchestrationV2ThreadShell> = [];

/**
 * The timeline with the streamed text. ChatView reads the thread through its quiet
 * atoms, which hold through text deltas; this reads the live turn items, so a
 * reasoning delta re-renders the timeline without re-rendering ChatView. Streamed
 * assistant text reaches only its own row, through useAssistantMessageText.
 */
export function ThreadTimeline({
  threadDetailRef,
  entriesInput,
  inlineArchiveRunIds,
  draftEntries,
  questionDismissals,
  historyComplete,
  activeThreadKey,
  syncing,
  detailLoading,
  sideChats = NO_SIDE_CHATS,
  renderSideChat,
  ...timelineProps
}: Omit<
  ComponentProps<typeof MessagesTimeline>,
  "timelineEntries" | "inlineSideChats" | "inlineBranchHeader"
> & {
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  threadDetailRef: ScopedThreadRef | null;
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems">;
  /** Inherited runs shown inline, where the parent already displays the shared prefix. */
  inlineArchiveRunIds?: ReadonlySet<RunId> | undefined;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  /** The user's question dismissals, placed in the timeline where they happened. */
  questionDismissals: ReadonlyArray<QuestionDismissal>;
  /** No older history is left to load, so a dismissal before the first row may show. */
  historyComplete: boolean;
  activeThreadKey: string | null;
  syncing: boolean;
  detailLoading: boolean;
  /** Drawn at the reply each belongs to, or above the timeline. */
  sideChats?: ReadonlyArray<OrchestrationV2ThreadShell>;
  renderSideChat?: (child: OrchestrationV2ThreadShell) => ReactNode;
}) {
  const visibleTurnItems = useTimelineVisibleTurnItems(threadDetailRef);
  const trackedAnswerThread = entriesInput.waitingCards === true ? threadDetailRef : null;
  useMountedTrackedAnswerTimeline(trackedAnswerThread);
  const trackedAsks = useThreadTrackedAsks(trackedAnswerThread);
  const trackedAnswerRefs =
    trackedAsks === undefined
      ? undefined
      : new Set(trackedAsks.flatMap((ask) => ask.answers.map((answer) => `${ask.id}/${answer.n}`)));
  const serverEntries = useIncrementalTimelineEntries(activeThreadKey, {
    ...entriesInput,
    ...(trackedAnswerRefs === undefined ? {} : { trackedAnswerRefs }),
    visibleTurnItems:
      inlineArchiveRunIds === undefined
        ? visibleTurnItems
        : visibleTurnItems.filter(
            (row) =>
              row.visibility !== "inherited" ||
              (row.item.runId !== null && inlineArchiveRunIds.has(row.item.runId)),
          ),
  });
  const plainEntries =
    draftEntries ?? withQuestionDismissals(serverEntries, questionDismissals, historyComplete);
  const waitingQuestionIds = useThreadWaitingQuestionIds(threadDetailRef);
  const hasLocalAnswer =
    threadDetailRef !== null &&
    plainEntries.some(
      (entry) =>
        entry.kind === "message" &&
        localQuestionAnswers(entry, threadDetailRef.threadId).length > 0,
    );
  const { workspace } = useThreadQuestionsWorkspace(
    threadDetailRef,
    entriesInput.waitingCards === true && (waitingQuestionIds !== "" || hasLocalAnswer),
  );
  const withQuestions =
    entriesInput.waitingCards === true && threadDetailRef !== null
      ? withUnplacedQuestionCards(
          plainEntries,
          [
            ...(waitingQuestionIds === "" ? [] : waitingQuestionIds.split(",")),
            ...submittedCorrectionRefs(
              plainEntries,
              threadDetailRef.threadId,
              workspace?.questions ?? [],
            ),
          ],
          historyComplete,
          scopedThreadKey(threadDetailRef),
          workspace?.questions,
        )
      : plainEntries;
  const entries =
    trackedAsks === undefined ? withQuestions : withUnplacedAnswerCards(withQuestions, trackedAsks);
  // The standalone archive needs the complete timeline when it opens from the inline pane.
  const cacheKey = inlineArchiveRunIds === undefined ? activeThreadKey : null;
  const displayedEntries = resolveThreadSwitchTimeline({
    loading: entries.length === 0 && syncing,
    activeThreadKey: cacheKey,
    nextEntries: entries,
    rememberedForActive: peekRememberedThreadTimeline<typeof entries>(cacheKey),
  });
  // New text leaves the places equal, so it does not draw every row again.
  const sideChatPlaces = useKeptWhileEqual(placeSideChats(sideChats, displayedEntries));
  const inlineSideChats =
    renderSideChat && sideChatPlaces.byReply.size > 0
      ? (messageId: MessageId) =>
          (sideChatPlaces.byReply.get(messageId) ?? []).map((child) => ({
            id: child.id,
            anchor: child.lineage.sideChatAnchor,
            node: renderSideChat(child),
          }))
      : undefined;
  const inlineBranchHeader =
    renderSideChat && sideChatPlaces.unplaced.length > 0 ? (
      <div className="mt-1.5 flex flex-col gap-1">
        {sideChatPlaces.unplaced.map(renderSideChat)}
      </div>
    ) : null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    if (detailLoading || entries.length === 0 || timelineHasEphemeralPreviewUrls(entries)) {
      return;
    }
    rememberReadyThreadTimeline({ threadKey: cacheKey, entries });
  }, [cacheKey, detailLoading, entries]);
  // The chat view shows this timeline above its composer.
  return (
    <PageAnswerComposerInView value>
      <MessagesTimeline
        {...timelineProps}
        timelineEntries={displayedEntries}
        entriesFromMemory={displayedEntries !== entries}
        inlineSideChats={inlineSideChats}
        inlineBranchHeader={inlineBranchHeader}
      />
    </PageAnswerComposerInView>
  );
}
