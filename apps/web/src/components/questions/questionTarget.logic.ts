import type { Group, GroupId, GroupProjection } from "@weave/contracts";

/** One goal or initiative a question can be tagged with, in menu order. */
export interface QuestionTargetOption {
  readonly id: GroupId;
  readonly name: string;
  readonly kind: "initiative" | "goal";
  /** The goal's initiative, so a goal named alike in two initiatives reads apart. */
  readonly path: string;
}

/** What the card's tag control shows for the question's current tag. */
export type QuestionTargetCurrent =
  | { readonly kind: "none" }
  | { readonly kind: "group"; readonly option: QuestionTargetOption; readonly settled: boolean }
  | { readonly kind: "unavailable" }
  /** The environment's groups have not loaded or it is offline, so the tag cannot be resolved. */
  | { readonly kind: "unknown" };

const taggable = (group: Group) =>
  (group.kind === "initiative" || group.kind === "goal") &&
  group.status !== "done" &&
  group.status !== "dropped";

/** A goal of a closed or missing initiative asks nothing more, so it is not offered either. */
const goalOpen = (group: Group, byId: ReadonlyMap<GroupId, Group>) => {
  if (!taggable(group)) return false;
  if (group.kind !== "goal") return true;
  const parent = group.parentId === null ? undefined : byId.get(group.parentId);
  return parent !== undefined && taggable(parent);
};

const toOption = (group: Group, parents: ReadonlyMap<GroupId, Group>): QuestionTargetOption => {
  const parent = group.parentId === null ? undefined : parents.get(group.parentId);
  return {
    id: group.id,
    name: group.name,
    kind: group.kind === "goal" ? "goal" : "initiative",
    path: group.kind === "goal" && parent ? `${parent.name} / ${group.name}` : group.name,
  };
};

const byOrder = (left: Group, right: Group) => left.order - right.order;

/**
 * The live initiatives and goals of one environment, each initiative followed by its goals, with the
 * question's current tag resolved against them. A goal whose initiative is closed is not offered. A
 * closed tag still names its goal; a tag the projection does not hold is unavailable, and one the
 * client has no projection to check yet is unknown.
 */
export function questionTargets(
  projection: Pick<GroupProjection, "groups"> | undefined,
  targetGroupId: GroupId | null | undefined,
): {
  readonly options: ReadonlyArray<QuestionTargetOption>;
  readonly current: QuestionTargetCurrent;
} {
  const groups = projection?.groups ?? [];
  const byId = new Map(groups.map((group) => [group.id, group]));
  const live = groups.filter(taggable);
  const initiatives = live.filter((group) => group.kind === "initiative").toSorted(byOrder);
  const goals = live.filter((group) => group.kind === "goal").toSorted(byOrder);
  const ordered: Group[] = [];
  for (const initiative of initiatives) {
    ordered.push(initiative);
    for (const goal of goals) {
      if (goal.parentId !== initiative.id) continue;
      ordered.push(goal);
    }
  }
  const options = ordered.map((group) => toOption(group, byId));

  if (targetGroupId === null || targetGroupId === undefined) {
    return { options, current: { kind: "none" } };
  }
  if (projection === undefined) return { options, current: { kind: "unknown" } };
  const target = byId.get(targetGroupId);
  if (target === undefined || (target.kind !== "initiative" && target.kind !== "goal")) {
    return { options, current: { kind: "unavailable" } };
  }
  return {
    options,
    current: { kind: "group", option: toOption(target, byId), settled: !goalOpen(target, byId) },
  };
}
