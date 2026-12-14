import { EnvironmentId, GroupId, ProjectId, type Group } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import { describeHistoryChange } from "./goalHistory.logic";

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
const lines = (before: Group, after: Group) =>
  describeHistoryChange({ entity: "group", before, after }, new Map(), new Map());

describe("describeHistoryChange", () => {
  it("names the reason a goal was paused or blocked", () => {
    const paused = { ...goal, status: "paused" as const, statusReason: "Release freeze" };
    expect(lines(goal, paused)).toEqual(["Migrate data · Marked paused: Release freeze"]);
    const blocked = { ...paused, status: "blocked" as const, statusReason: "Waiting on ops" };
    expect(lines(paused, blocked)).toEqual(["Migrate data · Marked blocked: Waiting on ops"]);
  });

  it("describes a reworded reason while the status stays", () => {
    const paused = { ...goal, status: "paused" as const, statusReason: "Release freeze" };
    expect(lines(paused, { ...paused, statusReason: "Freeze until Monday" })).toEqual([
      "Migrate data · Reason changed: Freeze until Monday",
    ]);
  });

  it("describes a resume without repeating the cleared reason", () => {
    const paused = { ...goal, status: "paused" as const, statusReason: "Release freeze" };
    expect(lines(paused, goal)).toEqual(["Migrate data · Marked active"]);
  });
});
