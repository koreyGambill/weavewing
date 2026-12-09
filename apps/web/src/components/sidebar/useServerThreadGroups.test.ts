import { EnvironmentId, GroupId, ProjectId, type Group } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { isSidebarGroupVisible, visibleSidebarGroupTree } from "./useServerThreadGroups";

const environmentId = EnvironmentId.make("home");
const projectId = ProjectId.make("project");
const time = "2026-01-01T00:00:00.000Z";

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

it("promotes visible children of a done initiative and preserves deeper descendants", () => {
  const done = group(1, { kind: "initiative", status: "done" });
  const child = group(2, { parentId: done.id });
  const grandchild = group(3, { parentId: child.id });
  const descendant = group(4, { parentId: grandchild.id });
  const goal = group(5, { kind: "goal", parentId: done.id });
  const records = [grandchild, done, descendant, goal, child];
  expect(visibleSidebarGroupTree(records, true)).toEqual([
    { ...child, parentId: null },
    grandchild,
    descendant,
  ]);
  expect(visibleSidebarGroupTree(records, false)).toEqual([done, child, grandchild, descendant]);
  expect(isSidebarGroupVisible(done, true)).toBe(false);
  expect(isSidebarGroupVisible(done, false)).toBe(true);
});
