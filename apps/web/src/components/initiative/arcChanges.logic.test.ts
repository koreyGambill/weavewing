import {
  EnvironmentId,
  GoalCheckId,
  GroupId,
  ProjectId,
  type GoalCheck,
  type Group,
  type GroupHistoryPage,
} from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { latestArcChanges } from "./arcChanges.logic";

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 9, 0, minutes)).toISOString();
const group = (id: number, name: string, extra: Partial<Group> = {}): Group => ({
  id: GroupId.make(`00000000-0000-4000-8000-${String(id).padStart(12, "0")}`),
  name,
  parentId: null,
  homeProject: { environmentId: EnvironmentId.make("env"), projectId: ProjectId.make("project") },
  kind: "goal",
  order: 0,
  notes: "",
  notesEditedAt: null,
  status: "active",
  statusChangedAt: null,
  leadThread: null,
  briefRef: null,
  trackerLinks: [],
  createdAt: at(0),
  updatedAt: at(0),
  ...extra,
});
const check = (status: GoalCheck["status"], reason?: string): GoalCheck => ({
  id: GoalCheckId.make("00000000-0000-4000-8000-000000000009"),
  title: "Prints on Android",
  kind: "verification",
  status,
  version: 1,
  recordedBy: { kind: "user" },
  recordedAt: at(0),
  withdrawn: false,
  ...(reason ? { reason } : {}),
});

/** Records each step in turn, a minute apart unless told otherwise, and tells the newest ones. */
function told(steps: ReadonlyArray<readonly [Group | null, Group]>, limit = 5, apart = 1) {
  const entries = steps
    .map(([before, after], index): GroupHistoryPage["entries"][number] => ({
      sequence: index + 1,
      occurredAt: at((index + 1) * apart),
      actor: { kind: "user" },
      changes: [{ entity: "group", before, after }],
    }))
    .toReversed();
  const groups = [labels, arc];
  return latestArcChanges(entries, groups, limit).map(
    ({ group, lead, text }) => `${group.name} · ${lead}${text ? ` · ${text}` : ""}`,
  );
}

const labels = group(1, "Print labels");
const arc = group(2, "Faster packing", { kind: "initiative" });
const left = group(3, "Moved to another arc");

it("tells the newest changes in words, each with its reason or result", () => {
  const blocked = {
    ...labels,
    status: "blocked" as const,
    statusReason: "The printer is on order.",
  };
  const asking = { ...labels, status: "needs_you" as const, statusReason: "Pick a paper size." };
  const failed = { ...labels, checks: [check("failed", "The last line is cut off.")] };
  const passed = { ...labels, checks: [check("passed")] };
  const noted = { ...passed, notes: "Works on both phones now. The margin is 3 mm." };
  const done = { ...noted, status: "done" as const };
  const dropped = { ...done, status: "dropped" as const, statusReason: "The printer is gone." };
  expect(
    told(
      [
        [null, labels],
        [labels, blocked],
        [blocked, labels],
        [labels, asking],
        [labels, failed],
        [failed, passed],
        [passed, noted],
        [noted, done],
        [done, dropped],
        [arc, { ...arc, notes: "Pack in half the time." }],
      ],
      10,
    ),
  ).toEqual([
    "Faster packing · Changed its aim",
    "Print labels · Dropped · The printer is gone.",
    "Print labels · Finished",
    "Print labels · New note · Works on both phones now.",
    "Print labels · A check passed · Prints on Android",
    "Print labels · A check failed · Prints on Android. The last line is cut off.",
    "Print labels · Needs you · Pick a paper size.",
    "Print labels · Resumed",
    "Print labels · Blocked · The printer is on order.",
    "Print labels · Added",
  ]);
});

it("tells a note and the status recorded moments before or after it as one change", () => {
  const noted = { ...labels, notes: "Committed. All tests pass." };
  const done = { ...noted, status: "done" as const };
  const paused = { ...labels, status: "paused" as const };
  const second = 1 / 60;
  expect(
    told(
      [
        [labels, noted],
        [noted, done],
      ],
      1,
      second,
    ),
  ).toEqual(["Print labels · Finished · Committed. All tests pass."]);
  expect(
    told(
      [
        [labels, paused],
        [paused, { ...paused, notes: "Stopped at your request." }],
      ],
      5,
      second,
    ),
  ).toEqual(["Print labels · Paused · Stopped at your request."]);
});

it("tells a rewritten note once, skips quiet changes and goals that left, and stops at its limit", () => {
  const drafts = ["First draft of the note.", "Second draft of the note."].map((notes) => ({
    ...labels,
    notes,
  }));
  const steps: Array<readonly [Group, Group]> = [
    [labels, { ...labels, status: "done" }],
    [labels, drafts[0]!],
    [drafts[0]!, drafts[1]!],
    [left, { ...left, status: "done" }],
    [labels, { ...labels, order: 4 }],
  ];
  expect(told(steps)).toEqual([
    "Print labels · New note · Second draft of the note.",
    "Print labels · Finished",
  ]);
  expect(told(steps, 1)).toHaveLength(1);
});
