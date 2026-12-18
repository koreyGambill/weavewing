import {
  EnvironmentId,
  GroupId,
  ProjectId,
  type Group,
  GroupTrackerLinkId,
} from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { describeGoalActivity } from "./goalHistory.logic";

const at = "2026-01-01T00:00:00.000Z";
const goal: Group = {
  id: GroupId.make("00000000-0000-4000-8000-000000000001"),
  name: "Migrate data",
  parentId: GroupId.make("00000000-0000-4000-8000-000000000002"),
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
  createdAt: at,
  updatedAt: at,
};

const link = {
  id: GroupTrackerLinkId.make("00000000-0000-4000-8000-000000000003"),
  tracker: "tracker",
  target: "ticket" as const,
  key: "EX-1",
  createdAt: at,
  updatedAt: at,
};
it("keeps recorded notes and cleared reasons alongside same-count tracker replacements", () => {
  const replacement = { ...link, key: "EX-2" };
  const activity = describeGoalActivity(
    {
      entity: "group",
      before: {
        ...goal,
        status: "blocked",
        notes: "First report",
        statusReason: "Waiting for review",
        trackerLinks: [link],
      },
      after: { ...goal, status: "done", notes: "Reviewed", trackerLinks: [replacement] },
    },
    new Map(),
  );

  expect(activity.summaries).toEqual([
    "Migrate data · Marked done · Notes updated · Tracker links changed",
  ]);
  expect(activity.details).toEqual([
    { label: "Status", before: "blocked", after: "done" },
    { label: "Notes", before: "First report", after: "Reviewed" },
    { label: "Status reason", before: "Waiting for review", after: null },
    { label: "Tracker links", before: [link], after: [replacement] },
  ]);
});

it("shows both complete ticket lists when one link is added or removed", () => {
  const second = {
    ...link,
    id: GroupTrackerLinkId.make("00000000-0000-4000-8000-000000000004"),
    key: "EX-2",
  };
  const one = { ...goal, trackerLinks: [link] };
  const two = { ...goal, trackerLinks: [link, second] };
  for (const [before, after] of [
    [one, two],
    [two, one],
  ] as const) {
    expect(describeGoalActivity({ entity: "group", before, after }, new Map()).details).toEqual([
      { label: "Tracker links", before: before.trackerLinks, after: after.trackerLinks },
    ]);
  }
});

it("does not attribute an existing note to the actor who marked the goal done", () => {
  const before = { ...goal, notes: "Existing note" };
  expect(
    describeGoalActivity(
      { entity: "group", before, after: { ...before, status: "done" } },
      new Map(),
    ).details,
  ).toEqual([{ label: "Status", before: "active", after: "done" }]);
});
