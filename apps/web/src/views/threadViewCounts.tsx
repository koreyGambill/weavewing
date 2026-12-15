import { useAtomValue } from "@effect/atom-react";
import { useOpenFollowUpCount } from "../components/reviews/FollowUps";
import { useThreadShell } from "../state/entities";
import { waitingCardsEnvironmentIdsAtom } from "../state/threadQuestions";
import { useThreadToolSignals } from "../components/ThreadToolsAttention";
import { useSideAreaThreadRef } from "../components/threadToolsHost";
import { ViewCount, type ViewCountProps } from "./ViewCount";
import {
  useSnoozedThreadsSplit,
  waitingToolListsAtom,
} from "../components/questions/waitingToolState";
import { waitingBadge } from "../components/questions/waitingTool.logic";

/** The agent's open checklist items and your open follow-up flags. */
export function ChecklistCount({ target, mark }: ViewCountProps) {
  const { listCount } = useThreadToolSignals(target.threadRef);
  const shell = useThreadShell(target.threadRef);
  const cards = useAtomValue(waitingCardsEnvironmentIdsAtom);
  const tracked =
    target.threadRef && cards.includes(target.threadRef.environmentId)
      ? (shell?.waitingCounts?.owed ?? 0) + (shell?.waitingCounts?.answer ?? 0)
      : 0;
  const count = listCount + useOpenFollowUpCount(target.threadRef) + tracked;
  return count === 0 ? null : <ViewCount mark={mark}>{count}</ViewCount>;
}

/**
 * Questions, tasks, decisions to confirm and record proposals to review in every thread not
 * snoozed, whether or not the tool shows snoozed threads; answers to read are left out, since
 * they hold up no agent. Amber while a question stops a thread.
 */
export function WaitingCount({ mark }: ViewCountProps) {
  const { count, blocking } = waitingBadge(
    useSnoozedThreadsSplit(useAtomValue(waitingToolListsAtom)).awake,
  );
  return count === 0 ? null : (
    <ViewCount mark={mark} warning={blocking}>
      {count}
    </ViewCount>
  );
}

/** What the Collaboration badge counts, by kind, for the rail's tooltip and description. */
export function WaitingCountHint() {
  const { label } = waitingBadge(useSnoozedThreadsSplit(useAtomValue(waitingToolListsAtom)).awake);
  return label ? <span className="block text-muted-foreground">{label}</span> : null;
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
