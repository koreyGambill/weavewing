import type { GroupMembership, GroupProjection, GroupStreamItem } from "@weave/contracts";

/**
 * The arcs and goals after one message of `groups.subscribe`: exactly the full list the server would
 * send now, in its order too. Null when the changes do not continue what is held, so load it again.
 */
export function applyGroupItem(
  held: GroupProjection | null,
  item: GroupStreamItem,
): GroupProjection | null {
  if (item.kind === undefined) return item;
  if (held === null || held.sequence !== item.afterSequence) return null;
  if (item.sequence === item.afterSequence) return held;
  const groups = new Map(held.groups.map((group) => [group.id, group]));
  for (const id of item.removedGroupIds) groups.delete(id);
  for (const group of item.groups) groups.set(group.id, group);
  // The server writes a changed membership anew, which puts it last.
  const changed = new Set<GroupMembership["id"]>([
    ...item.removedMembershipIds,
    ...item.memberships.map(({ id }) => id),
  ]);
  return {
    ...held,
    sequence: item.sequence,
    groups: [...groups.values()],
    memberships: [...held.memberships.filter(({ id }) => !changed.has(id)), ...item.memberships],
  };
}
