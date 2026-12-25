import type { Group, GroupId, GroupTrackerLink } from "@weave/contracts";
import { isBitwingKey } from "../../ticketTracker/bitwingKey.ts";

/** Other programs link their own records, whose keys mean nothing to Bitwing. */
export const isBitwingTicket = ({ tracker, target }: GroupTrackerLink) =>
  target === "ticket" && tracker.toLowerCase() === "bitwing";

/** The Bitwing tickets of a finished goal that no other goal still works on. */
export function ticketsToSettle(
  groups: ReadonlyArray<Group>,
  goalId: GroupId,
): ReadonlyArray<string> {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const keysOf = (group: Group) => group.trackerLinks.filter(isBitwingTicket).map(({ key }) => key);
  const isOpen = (goal: Group) => {
    if (goal.status === "done" || goal.status === "dropped") return false;
    let above: Group | undefined = goal;
    while (above?.kind === "goal")
      above = above.parentId === null ? undefined : byId.get(above.parentId);
    // Nobody works on what a finished arc left open.
    return above?.status !== "done";
  };
  const goal = byId.get(goalId);
  if (goal?.kind !== "goal" || goal.status !== "done") return [];
  const held = new Set(
    groups.filter((group) => group.kind === "goal" && isOpen(group)).flatMap(keysOf),
  );
  return [...new Set(keysOf(goal))].filter((key) => !held.has(key));
}

export function renderTicketReminder(
  open: ReadonlyArray<string>,
  unreadable: ReadonlyArray<string>,
): string {
  // Whoever adds a link writes its key, so any other text must stay out of an agent's instructions.
  const named = unreadable.filter(isBitwingKey);
  const unusable = unreadable.length - named.length;
  return [
    open.length > 0 &&
      `Linked tickets still open: ${open.join(", ")}. Should they be closed? Compare each with what was delivered. Close it if that is clear and your instructions allow it; otherwise ask the user.`,
    named.length > 0 &&
      `Could not read the status of linked tickets: ${named.join(", ")}. Check them, or tell the user their status is unknown.`,
    unusable > 0 &&
      `${unusable} linked ${unusable === 1 ? "ticket" : "tickets"} with an unusable key. Tell the user.`,
  ]
    .filter((line) => line !== false)
    .join("\n");
}

type TicketRef = Pick<GroupTrackerLink, "tracker" | "target" | "key">;
export const isSameTicket = (left: TicketRef, right: TicketRef) =>
  left.target === right.target &&
  left.key === right.key &&
  left.tracker.toLowerCase() === right.tracker.toLowerCase();

/** What `link_ticket` answers when the goal does not hold the link it sent. Empty when it does. */
export const renderTicketLink = (
  groups: ReadonlyArray<Group>,
  groupId: GroupId,
  link: TicketRef & Pick<GroupTrackerLink, "id">,
) => {
  const links = groups.find(({ id }) => id === groupId)?.trackerLinks ?? [];
  if (links.some(({ id }) => id === link.id)) return "";
  // A repeated call answers from its receipt, even when the user has removed the link since.
  return links.some((other) => isSameTicket(other, link))
    ? `${link.key} was already linked to this goal. Nothing more to do.`
    : `${link.key} is not linked to this goal now.`;
};

const SHOWN_TRACKER_LINKS = 5;
/** What an agent reads of a goal's links, newest first, so it can check the one it just added. */
export const shownTrackerLinks = ({ trackerLinks }: Pick<Group, "trackerLinks">) => {
  const leftOut = trackerLinks.length - SHOWN_TRACKER_LINKS;
  return {
    trackerLinks: trackerLinks
      .slice(-SHOWN_TRACKER_LINKS)
      .toReversed()
      .map(({ tracker, key, title, url }) => ({
        tracker,
        key,
        ...(title === undefined ? {} : { title }),
        ...(url === undefined ? {} : { url }),
      })),
    ...(leftOut > 0 ? { trackerLinksLeftOut: leftOut } : {}),
  };
};
