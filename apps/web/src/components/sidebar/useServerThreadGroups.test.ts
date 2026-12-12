import {
  EnvironmentId,
  GroupId,
  ProjectId,
  ThreadId,
  GroupImportInput,
  type Group,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import {
  diffSidebarGroupCommands,
  isSidebarGroupVisible,
  planLegacyGroupImport,
  visibleSidebarGroupTree,
} from "./useServerThreadGroups";

const environmentId = EnvironmentId.make("home");
const projectId = ProjectId.make("project");
const time = "2026-01-01T00:00:00.000Z";
const encodeGroupImport = Schema.encodeSync(Schema.fromJsonString(GroupImportInput));

function group(id: number, overrides: Partial<Group> = {}): Group {
  return {
    id: GroupId.make(`00000000-0000-4000-8000-${String(id).padStart(12, "0")}`),
    name: String(id),
    homeProject: { environmentId, projectId },
    parentId: null,
    kind: "group",
    order: 0,
    notes: "",
    notesEditedAt: null,
    status: null,
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: time,
    updatedAt: time,
    ...overrides,
  };
}

it("sections only plain groups when initiatives are on, promoting an initiative's children", () => {
  const done = group(1, { kind: "initiative", status: "done" });
  const child = group(2, { parentId: done.id });
  const grandchild = group(3, { parentId: child.id });
  const descendant = group(4, { parentId: grandchild.id });
  const goal = group(5, { kind: "goal", parentId: done.id });
  const active = group(6, { kind: "initiative", status: "active", order: 1 });
  const records = [grandchild, done, descendant, goal, child, active];
  expect(visibleSidebarGroupTree(records, true)).toEqual([
    { ...child, parentId: null },
    grandchild,
    descendant,
  ]);
  expect(visibleSidebarGroupTree(records, false)).toEqual([
    done,
    child,
    grandchild,
    descendant,
    active,
  ]);
  expect(isSidebarGroupVisible(done, true)).toBe(false);
  expect(isSidebarGroupVisible(done, false)).toBe(true);
});

it("diffs changes in one membership without disturbing the same thread in another group", () => {
  const first = group(1);
  const second = group(2);
  const a = ThreadId.make("a");
  const b = ThreadId.make("b");
  const c = ThreadId.make("c");
  const threads = [a, b, c].map((id) => ({ id, environmentId, projectId }));
  const project = { id: projectId, environmentId };
  const previous = {
    groups: [
      { id: first.id, name: first.name, collapsed: false, threadKeys: ["home:a", "home:b"] },
      { id: second.id, name: second.name, collapsed: false, threadKeys: ["home:a"] },
    ],
    ungroupedOrder: [],
    fixedUngroupedOrder: [],
    ungroupedName: null,
    ungroupedIndex: 0,
    ungroupedCollapsed: false,
  };
  const next = {
    ...previous,
    groups: [
      { ...previous.groups[0]!, name: "Renamed", threadKeys: ["home:b", "home:c"] },
      { ...previous.groups[1]!, collapsed: true },
    ],
  };
  expect(
    diffSidebarGroupCommands(
      previous,
      next,
      [first, second],
      threads,
      [project],
      new Set([environmentId]),
    ).get(environmentId),
  ).toEqual([
    { type: "group.rename", groupId: first.id, name: "Renamed" },
    { type: "membership.remove", groupId: first.id, threadId: a },
    { type: "membership.reorder", groupId: first.id, threadId: b, order: 0 },
    { type: "membership.add", groupId: first.id, threadId: c, order: 1 },
  ]);
});

it("retries a pending legacy import with its original command and group IDs", () => {
  const projects = [{ id: projectId, environmentId }];
  const groups = [{ id: "old", name: "Planning", threadKeys: ["home:a"], collapsed: true }];
  const planned = planLegacyGroupImport(groups, projects, environmentId, null)!;
  const stored = encodeGroupImport(planned.input);
  const replay = planLegacyGroupImport(
    [{ ...groups[0]!, threadKeys: ["home:b"] }],
    projects,
    environmentId,
    stored,
  );
  expect(replay?.input).toEqual(planned.input);
  expect(replay?.collapsed.map(({ id }) => id)).toEqual([planned.input.groups[0]!.groupId]);
  expect(planLegacyGroupImport(groups, projects, environmentId, "done")).toBeNull();
});
