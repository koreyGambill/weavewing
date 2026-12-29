import { goalNoteLead } from "@weave/client-runtime/goal-brief";
import { goalFinished, goalNeed, goalReason } from "@weave/client-runtime/goals";
import type { WorkStatus } from "@weave/client-runtime/work-status";
import type { Group, GroupHistoryPage } from "@weave/contracts";

/** A status the goal or arc now has, a check's result, or something that is neither. */
type ArcChangeKind =
  | Extract<WorkStatus, "done" | "blocked" | "paused" | "dropped">
  | "failed"
  | "passed"
  | "note"
  | "plain";

export interface ArcChange {
  readonly id: string;
  readonly kind: ArcChangeKind;
  readonly group: Pick<Group, "id" | "kind" | "name">;
  /** What happened, in a word or two, such as "Finished". */
  readonly lead: string;
  readonly text: string | null;
  readonly at: string;
}

/** An agent's one update to a goal is recorded as a note and a status, moments apart. */
const ONE_UPDATE_MS = 10_000;

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** The one thing worth saying about a recorded change, or null when nothing is. */
function describe(
  before: Group | null,
  after: Group,
): Pick<ArcChange, "kind" | "lead" | "text"> | null {
  const note = after.notes === (before?.notes ?? "") ? null : goalNoteLead(after.notes) || null;
  // An arc's note is its aim, which shows above the changes.
  const aim = after.kind === "initiative";
  if (before === null) return { kind: "plain", lead: "Added", text: aim ? null : note };
  if (before.status !== after.status || before.statusReason !== after.statusReason) {
    if (after.status === "done") return { kind: "done", lead: "Finished", text: note };
    if (after.status === "dropped")
      return { kind: "dropped", lead: "Dropped", text: after.statusReason ?? note };
    const halted = goalReason(after);
    if (halted) return { kind: halted.status, lead: halted.label, text: halted.reason };
    if (after.status === "blocked" || after.status === "paused")
      return {
        kind: after.status,
        lead: after.status === "blocked" ? "Blocked" : "Paused",
        text: note,
      };
    const need = goalNeed(after);
    if (need) return { kind: "plain", lead: "Needs you", text: need };
    if (goalFinished(before.status)) return { kind: "plain", lead: "Reopened", text: note };
    if (before.status === "blocked" || before.status === "paused")
      return { kind: "plain", lead: "Resumed", text: note };
  }
  const prior = new Map(before.checks?.map((check) => [check.id, check.status]));
  const moved = (status: "failed" | "passed") =>
    (after.checks ?? []).filter(
      (check) => !check.withdrawn && check.status === status && prior.get(check.id) !== status,
    );
  const failed = moved("failed");
  if (failed[0])
    return {
      kind: "failed",
      lead: failed.length === 1 ? "A check failed" : `${failed.length} checks failed`,
      text: [sentence(failed[0].title), failed[0].reason && goalNoteLead(failed[0].reason)]
        .filter(Boolean)
        .join(" "),
    };
  if (note && aim) return { kind: "note", lead: "Changed its aim", text: null };
  if (note) return { kind: "note", lead: "New note", text: note };
  const passed = moved("passed");
  if (passed[0])
    return {
      kind: "passed",
      lead: passed.length === 1 ? "A check passed" : `${passed.length} checks passed`,
      text: passed[0].title,
    };
  const known = new Set(before.decisions?.map(({ id }) => id));
  const decision = after.decisions?.find(({ id, withdrawn }) => !withdrawn && !known.has(id));
  return decision ? { kind: "plain", lead: "Decided", text: decision.choice } : null;
}

/**
 * What last happened on an arc and its goals, newest first. Of several alike on one goal, such as a
 * note rewritten all day, only the latest is told, and a note that came with a status is told with
 * it. `groups` gives the names used now; a goal that has left the arc is not told of.
 */
export function latestArcChanges(
  entries: GroupHistoryPage["entries"],
  groups: ReadonlyArray<Pick<Group, "id" | "kind" | "name">>,
  limit: number,
): ArcChange[] {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const told = new Set<string>();
  const changes: ArcChange[] = [];
  // Entries come in the order they were recorded, which a corrected clock can set apart from time.
  const newest = entries.toSorted((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
  for (const { sequence, occurredAt, changes: recorded } of newest) {
    for (const change of recorded) {
      if (change.entity !== "group" || !change.after) continue;
      const group = byId.get(change.after.id);
      const news = group && describe(change.before, change.after);
      if (!news) continue;
      const index = changes.findLastIndex((shown) => shown.group.id === group.id);
      const next = changes[index];
      const [status, note] = next?.kind === "note" ? [news, next] : [next, news];
      if (
        next !== undefined &&
        Date.parse(next.at) - Date.parse(occurredAt) <= ONE_UPDATE_MS &&
        note.kind === "note" &&
        note.text !== null &&
        status !== undefined &&
        status.kind !== "note" &&
        status.text === null &&
        (status === next || !told.has(`${group.id}:${status.lead}`))
      ) {
        told.add(`${group.id}:${news.lead}`);
        changes[index] = { ...next, kind: status.kind, lead: status.lead, text: note.text };
        continue;
      }
      if (told.has(`${group.id}:${news.lead}`)) continue;
      told.add(`${group.id}:${news.lead}`);
      changes.push({ ...news, id: `${sequence}:${group.id}`, group, at: occurredAt });
      // One more than asked for, so the last one told has had its chance at a note.
      if (changes.length > limit) return changes.slice(0, limit);
    }
  }
  return changes.slice(0, limit);
}
