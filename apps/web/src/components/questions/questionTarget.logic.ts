import type { Group, GroupId, GroupProjection } from "@weave/contracts";

import { goalInitiative, groupAncestors, initiativeGoalTree } from "@weave/client-runtime/goals";

/** One goal or initiative a question can be tagged with, in menu order. */
export interface QuestionTargetOption {
  readonly id: GroupId;
  readonly name: string;
  readonly kind: "initiative" | "goal";
  /** The goal's initiative and parent goals, so a goal named alike elsewhere reads apart. */
  readonly path: string;
  /** Nesting under its initiative: 0 for an initiative, 1 for its goals, and so on. */
  readonly depth: number;
  /** A finished goal listed only because an open goal sits beneath it; it cannot be picked. */
  readonly context: boolean;
}

/** What the card's tag control shows for the question's current tag. */
export type QuestionTargetCurrent =
  | { readonly kind: "none" }
  | { readonly kind: "group"; readonly option: QuestionTargetOption; readonly settled: boolean }
  | { readonly kind: "unavailable" }
  /** The environment's groups have not loaded or it is offline, so the tag cannot be resolved. */
  | { readonly kind: "unknown" };

const finished = (group: Group) => group.status === "done" || group.status === "dropped";

/** An open initiative, or an open goal of an open initiative; a finished parent goal does not close it. */
const taggable = (group: Group, groups: readonly Group[]) => {
  if (finished(group)) return false;
  if (group.kind === "initiative") return true;
  if (group.kind !== "goal") return false;
  const initiative = goalInitiative(groups, group);
  return initiative !== undefined && !finished(initiative);
};

const toOption = (
  group: Group,
  groups: readonly Group[],
  depth: number,
  context = false,
): QuestionTargetOption => ({
  id: group.id,
  name: group.name,
  kind: group.kind === "goal" ? "goal" : "initiative",
  path: [...groupAncestors(groups, group).toReversed(), group]
    .map((entry) => entry.name)
    .join(" / "),
  depth,
  context,
});

const byOrder = (left: Group, right: Group) => left.order - right.order;

/**
 * The open initiatives of one environment, each followed by its open goals at every depth, with the
 * question's current tag resolved against them. A finished goal shows as context only above an open
 * one. A closed tag still names its goal; a tag the projection does not hold is unavailable, and one
 * the client has no projection to check yet is unknown.
 */
export function questionTargets(
  projection: Pick<GroupProjection, "groups"> | undefined,
  targetGroupId: GroupId | null | undefined,
): {
  readonly options: ReadonlyArray<QuestionTargetOption>;
  readonly current: QuestionTargetCurrent;
} {
  const groups = projection?.groups ?? [];
  const options: QuestionTargetOption[] = [];
  for (const initiative of groups
    .filter((group) => group.kind === "initiative" && !finished(group))
    .toSorted(byOrder)) {
    options.push(toOption(initiative, groups, 0));
    const tree = initiativeGoalTree(groups, initiative);
    const openBelow = new Set(
      tree
        .filter(({ goal }) => !finished(goal))
        .flatMap(({ goal }) => groupAncestors(groups, goal).map((parent) => parent.id)),
    );
    for (const { goal, depth } of tree) {
      if (!finished(goal)) options.push(toOption(goal, groups, depth + 1));
      else if (openBelow.has(goal.id)) options.push(toOption(goal, groups, depth + 1, true));
    }
  }

  if (targetGroupId === null || targetGroupId === undefined) {
    return { options, current: { kind: "none" } };
  }
  if (projection === undefined) return { options, current: { kind: "unknown" } };
  const target = groups.find((group) => group.id === targetGroupId);
  if (target === undefined || (target.kind !== "initiative" && target.kind !== "goal")) {
    return { options, current: { kind: "unavailable" } };
  }
  return {
    options,
    current: {
      kind: "group",
      option: toOption(target, groups, groupAncestors(groups, target).length),
      settled: !taggable(target, groups),
    },
  };
}
