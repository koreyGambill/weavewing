import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentGuardedRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";
import {
  WS_METHODS,
  type EnvironmentId,
  type GoalReview,
  type GoalReviewAnswer,
  type GoalReviewId,
  type GoalReviewPin,
  type Group,
  type GroupId,
} from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { create } from "zustand";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { groupProjectionQueryAtom } from "../../state/groups";
import type { PhaseFile } from "./goalPhases.logic";

/** One review the user can open, with where it belongs. */
export interface QueuedReview {
  readonly environmentId: EnvironmentId;
  readonly goalId: GroupId;
  readonly goal: string;
  readonly arc: { readonly id: GroupId; readonly name: string } | null;
  readonly id: GoalReviewId;
  readonly question: string;
}

/** What the user has written on a review and not sent yet. */
export interface ReviewDraft {
  readonly marking: boolean;
  readonly pins: readonly (GoalReviewPin & { readonly id: string })[];
  readonly note: string;
}
export const EMPTY_DRAFT: ReviewDraft = { marking: false, pins: [], note: "" };

/** The offers that count: a dropped goal keeps its own, but nobody needs to look at them. */
export const openReviewsOf = (goal: Pick<Group, "openReviews" | "status">) =>
  goal.status === "dropped" ? [] : (goal.openReviews ?? []);

function arcOf(groups: ReadonlyMap<GroupId, Group>, goal: Group) {
  let group: Group | undefined = goal;
  while (group?.kind === "goal")
    group = group.parentId === null ? undefined : groups.get(group.parentId);
  return group;
}

/**
 * The reviews that follow one another: the goal's own, then the rest of its arc, each goal's in the
 * order they were offered. `first` leads when one was chosen.
 */
export function reviewQueue(
  environmentId: EnvironmentId,
  all: readonly Group[],
  from: { readonly goalId?: GroupId; readonly arcId?: GroupId; readonly first?: GoalReviewId },
): QueuedReview[] {
  const groups = new Map(all.map((group) => [group.id, group]));
  const start = from.goalId && groups.get(from.goalId);
  const arcId = from.arcId ?? (start && arcOf(groups, start)?.id);
  const queue = all.flatMap((goal) => {
    const arc = goal.kind === "goal" ? arcOf(groups, goal) : undefined;
    if (goal.kind !== "goal" || (goal.id !== from.goalId && arc?.id !== arcId)) return [];
    return openReviewsOf(goal).map(({ id, question }) => ({
      environmentId,
      goalId: goal.id,
      goal: goal.name,
      arc: arc === undefined ? null : { id: arc.id, name: arc.name },
      id,
      question,
    }));
  });
  const rank = ({ id, goalId }: QueuedReview) =>
    id === from.first ? 0 : goalId === from.goalId ? 1 : 2;
  return queue.toSorted((a, b) => rank(a) - rank(b));
}

interface GoalReviewStore {
  readonly queue: readonly QueuedReview[];
  readonly drafts: ReadonlyMap<GoalReviewId, ReviewDraft>;
  readonly show: (queue: readonly QueuedReview[]) => void;
  readonly close: () => void;
  readonly draft: (id: GoalReviewId, draft: ReviewDraft) => void;
}

export const useGoalReviewStore = create<GoalReviewStore>((set, get) => ({
  queue: [],
  drafts: new Map(),
  show: (queue) => set({ queue }),
  close: () => set({ queue: [] }),
  draft: (id, draft) => set({ drafts: new Map(get().drafts).set(id, draft) }),
}));

/** Opens the reviews of a goal or an arc, as they are at this moment. */
export function openReviews(
  environmentId: EnvironmentId,
  from: Parameters<typeof reviewQueue>[2],
): void {
  const projection = AsyncResult.getOrElse(
    appAtomRegistry.get(groupProjectionQueryAtom(environmentId)),
    () => null,
  );
  const queue = reviewQueue(environmentId, projection?.groups ?? [], from);
  if (queue.length > 0) useGoalReviewStore.getState().show(queue);
}

const goalReviewsVersionAtom = Atom.family((key: string) => {
  const [environmentId, goalId] = JSON.parse(key) as [EnvironmentId, GroupId];
  return Atom.make((get) => {
    const projection = AsyncResult.getOrElse(
      get(groupProjectionQueryAtom(environmentId)),
      () => null,
    );
    const goal = projection?.groups.find(({ id }) => id === goalId);
    return JSON.stringify(goal?.openReviews?.map(({ id }) => id) ?? []);
  });
});

const arcReviewCountAtom = Atom.family((key: string) => {
  const [environmentId, arcId] = JSON.parse(key) as [EnvironmentId, GroupId];
  return Atom.make((get) => {
    const projection = AsyncResult.getOrElse(
      get(groupProjectionQueryAtom(environmentId)),
      () => null,
    );
    return reviewQueue(environmentId, projection?.groups ?? [], { arcId }).length;
  });
});

/** How many reviews the goals of an arc offer. A number, so nothing else about them redraws it. */
export const useArcReviewCount = (environmentId: EnvironmentId, arcId: GroupId) =>
  useAtomValue(arcReviewCountAtom(JSON.stringify([environmentId, arcId])));

/** Every review of a goal, read again whenever one is offered, answered or taken back. */
export const goalReviewsQuery = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "groups:goal-reviews",
  tag: WS_METHODS.groupsGoalReviews,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    goalReviewsVersionAtom(JSON.stringify([environmentId, input.goalId])),
});

/** What is proven comes first, then what is not, the results of the goal among them. */
export function reviewFacts({ proven, unproven, results }: GoalReview["offer"]) {
  const passed = results.filter(({ result }) => result === "passed");
  const rest = results.filter(({ result }) => result !== "passed");
  const outcome = { failed: "failed", partial: "partly", skipped: "skipped" } as const;
  return [
    ...passed.map(({ headline }) => ({ text: `${headline}: passed`, proven: true })),
    ...proven.map((text) => ({ text, proven: true })),
    ...rest.map(({ headline, result }) => ({
      text:
        result === undefined || result === "passed" ? headline : `${headline}: ${outcome[result]}`,
      proven: false,
    })),
    ...unproven.map((text) => ({ text, proven: false })),
  ];
}

export const reviewFiles = ({ offer, offeredBy }: GoalReview): PhaseFile[] =>
  offer.files.map((file) => ({ ...file, thread: file.thread ?? offeredBy.thread }));

/** An answer as the user sees it back. */
export function answerLabel(answer: GoalReviewAnswer) {
  if (answer.kind === "good") return "Looks good";
  if (answer.kind === "no_need") return "No need";
  const notes =
    answer.pins.filter(({ note }) => note.trim() !== "").length +
    (answer.note.trim() === "" ? 0 : 1);
  return `Something is off, ${notes} ${notes === 1 ? "note" : "notes"}`;
}
