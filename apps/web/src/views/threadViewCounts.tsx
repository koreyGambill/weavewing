import { useAtomValue } from "@effect/atom-react";
import { useOpenFollowUpCount } from "../components/reviews/FollowUps";
import { useThreadToolSignals } from "../components/ThreadToolsAttention";
import { useSideAreaThreadRef } from "../components/threadToolsHost";
import { DeferEnvironmentQueries } from "../state/query";
import { ViewCount, type ViewCountProps } from "./ViewCount";
import {
  useSnoozedThreadsSplit,
  waitingToolListsAtom,
} from "../components/questions/waitingToolState";
import { flaggedLabel, waitingBadge } from "../components/questions/waitingTool.logic";

export function ChecklistCount({ target, mark }: ViewCountProps) {
  const { listCount } = useThreadToolSignals(target.threadRef);
  // A deferred read isn't told when the bookmarks arrive, so the count would wait for an unrelated
  // redraw. An open chat loads the same list, so reading it here adds no request.
  return (
    <DeferEnvironmentQueries value={false}>
      <OpenMarksCount listCount={listCount} threadRef={target.threadRef} mark={mark} />
    </DeferEnvironmentQueries>
  );
}

function OpenMarksCount({
  listCount,
  threadRef,
  mark,
}: {
  listCount: number;
  threadRef: ViewCountProps["target"]["threadRef"];
  mark: ViewCountProps["mark"];
}) {
  const count = listCount + useOpenFollowUpCount(threadRef);
  return count === 0 ? null : <ViewCount mark={mark}>{count}</ViewCount>;
}

/**
 * Questions and tasks in every thread not snoozed, whether or not the tool shows snoozed threads;
 * answers to read are left out, since they hold up no agent. Amber while a question stops a thread.
 * With nothing counted, open flagged passages show a quiet mark instead, never a number.
 */
export function WaitingCount({ mark }: ViewCountProps) {
  const { count, blocking, flagged } = waitingBadge(
    useSnoozedThreadsSplit(useAtomValue(waitingToolListsAtom)).awake,
  );
  if (count > 0)
    return (
      <ViewCount mark={mark} warning={blocking}>
        {count}
      </ViewCount>
    );
  return flagged === 0 ? null : (
    <ViewCount mark={mark} quiet>
      {flaggedLabel(flagged)}
    </ViewCount>
  );
}

/** What the Collaboration badge counts, by kind, and what is flagged, for the rail's tooltip. */
export function WaitingCountHint() {
  const { label, flagged } = waitingBadge(
    useSnoozedThreadsSplit(useAtomValue(waitingToolListsAtom)).awake,
  );
  const parts = [label || null, flagged > 0 ? flaggedLabel(flagged) : null].filter(
    (part) => part !== null,
  );
  return parts.length > 0 ? (
    <span className="block text-muted-foreground">{parts.join(" · ")}</span>
  ) : null;
}

/**
 * Questions agents asked in this thread's artifacts that still wait for an answer, else a mark when
 * the thread's ticket needs review.
 */
export function LibraryCount({ target, mark }: ViewCountProps) {
  const { questionCount, ticketState } = useThreadToolSignals(target.threadRef);
  if (questionCount > 0) return <ViewCount mark={mark}>{questionCount}</ViewCount>;
  return ticketState === "needs_review" ? <ViewCount mark={mark}>Needs review</ViewCount> : null;
}

/** What the Library mark stands for, for the rail's tooltip. */
export function LibraryCountHint() {
  const { questionCount, ticketState } = useThreadToolSignals(useSideAreaThreadRef());
  const parts = [
    questionCount > 0
      ? `${questionCount} artifact ${questionCount === 1 ? "question" : "questions"} to answer`
      : null,
    ticketState === "needs_review" ? "Ticket needs review" : null,
  ].filter((part) => part !== null);
  return parts.length ? (
    <span className="block text-muted-foreground">{parts.join(" · ")}</span>
  ) : null;
}
