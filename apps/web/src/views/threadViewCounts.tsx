import { useAtomValue } from "@effect/atom-react";
import { useOpenFollowUpCount } from "../components/reviews/FollowUps";
import { useThreadShell } from "../state/entities";
import { waitingCardsEnvironmentIdsAtom } from "../state/threadQuestions";
import { useThreadToolSignals } from "../components/ThreadToolsAttention";
import { ViewCount, type ViewCountProps } from "./ViewCount";
import { waitingToolListsAtom } from "../components/questions/waitingToolState";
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
 * Questions, tasks, decisions to confirm and record proposals to review in every thread; answers
 * to read are left out, since they hold up no agent. Amber while a question stops a thread.
 */
export function WaitingCount({ mark }: ViewCountProps) {
  const { count, blocking, label } = waitingBadge(useAtomValue(waitingToolListsAtom));
  if (count === 0) return null;
  return (
    <>
      {mark ? <span className="sr-only">{label}</span> : null}
      <ViewCount mark={mark} warning={blocking}>
        {count}
      </ViewCount>
    </>
  );
}

/** What the Waiting badge counts, by kind, for the rail's tooltip. */
export function WaitingCountHint() {
  const { label } = waitingBadge(useAtomValue(waitingToolListsAtom));
  return label ? <span className="block text-muted-foreground">{label}</span> : null;
}

/** Questions agents asked in this thread's artifacts that still wait for an answer. */
export function ArtifactsCount({ target, mark }: ViewCountProps) {
  const { questionCount } = useThreadToolSignals(target.threadRef);
  return questionCount === 0 ? null : <ViewCount mark={mark}>{questionCount}</ViewCount>;
}

/** Marks Links when the thread's ticket needs review. */
export function LinksCount({ target, mark }: ViewCountProps) {
  const { ticketState } = useThreadToolSignals(target.threadRef);
  return ticketState === "needs_review" ? <ViewCount mark={mark}>Needs review</ViewCount> : null;
}
