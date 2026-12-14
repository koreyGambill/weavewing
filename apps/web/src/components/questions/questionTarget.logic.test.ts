import type { Group, GroupId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { questionTargets } from "./questionTarget.logic";

const group = (
  id: string,
  kind: Group["kind"],
  overrides: Partial<Pick<Group, "parentId" | "order" | "status" | "name">> = {},
) =>
  ({
    id,
    name: id,
    kind,
    parentId: null,
    order: 0,
    status: "active",
    ...overrides,
  }) as unknown as Group;

const projection = {
  groups: [
    group("Ship", "initiative", { order: 1 }),
    group("Build", "initiative", { order: 0 }),
    group("Faster CI", "goal", { parentId: "Build" as Group["id"], order: 1 }),
    group("Green main", "goal", { parentId: "Build" as Group["id"], order: 0 }),
    group("Launch", "goal", { parentId: "Ship" as Group["id"] }),
    group("Stray", "goal", { parentId: "Gone" as Group["id"] }),
    group("Folder", "group"),
    group("Old", "goal", { parentId: "Ship" as Group["id"], status: "done" }),
    group("Shelved", "initiative", { status: "dropped" }),
    group("Left open", "goal", { parentId: "Shelved" as Group["id"] }),
    group("Grandchild", "goal", { parentId: "Old" as Group["id"] }),
  ],
};

describe("questionTargets", () => {
  it("lists live initiatives in order, each followed by its goals, and no goal without one", () => {
    const { options } = questionTargets(projection, undefined);
    expect(options.map((option) => option.path)).toEqual([
      "Build",
      "Build / Green main",
      "Build / Faster CI",
      "Ship",
      "Ship / Launch",
      "Ship / Old",
      "Ship / Old / Grandchild",
    ]);
    expect(options.map((option) => option.kind)).toEqual([
      "initiative",
      "goal",
      "goal",
      "initiative",
      "goal",
      "goal",
      "goal",
    ]);
  });

  it("resolves an untagged question to none, whether its tag is absent or cleared", () => {
    expect(questionTargets(projection, undefined).current).toEqual({ kind: "none" });
    expect(questionTargets(projection, null).current).toEqual({ kind: "none" });
  });

  it("names a live tag with its initiative", () => {
    expect(questionTargets(projection, "Launch" as GroupId).current).toEqual({
      kind: "group",
      option: {
        id: "Launch",
        name: "Launch",
        kind: "goal",
        path: "Ship / Launch",
        depth: 1,
        context: false,
      },
      settled: false,
    });
  });

  it("keeps naming a done or dropped tag, marked settled, and lists it only as context", () => {
    const { options, current } = questionTargets(projection, "Old" as GroupId);
    expect(current).toMatchObject({ kind: "group", settled: true, option: { path: "Ship / Old" } });
    expect(options.find((option) => option.id === "Old")).toMatchObject({ context: true });
  });

  it("offers an open grandchild below a finished goal, nested under it with its full path", () => {
    const { options, current } = questionTargets(projection, "Grandchild" as GroupId);
    expect(current).toMatchObject({ kind: "group", settled: false });
    expect(options.find((option) => option.id === "Grandchild")).toEqual({
      id: "Grandchild",
      name: "Grandchild",
      kind: "goal",
      path: "Ship / Old / Grandchild",
      depth: 2,
      context: false,
    });
  });

  it("treats an open goal of a closed initiative as closed", () => {
    expect(questionTargets(projection, "Left open" as GroupId).current).toMatchObject({
      kind: "group",
      settled: true,
      option: { path: "Shelved / Left open" },
    });
  });

  it("calls a tag unavailable when the environment's groups do not hold it or it is a folder", () => {
    expect(questionTargets(projection, "Deleted" as GroupId).current).toEqual({
      kind: "unavailable",
    });
    expect(questionTargets(projection, "Folder" as GroupId).current).toEqual({
      kind: "unavailable",
    });
  });

  it("calls a tag unknown, not unavailable, before the environment's groups load", () => {
    expect(questionTargets(undefined, "Launch" as GroupId)).toEqual({
      options: [],
      current: { kind: "unknown" },
    });
  });
});
