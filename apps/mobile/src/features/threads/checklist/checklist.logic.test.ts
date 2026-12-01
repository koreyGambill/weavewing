import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
  ThreadWorkspaceError,
  type ListItem,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  checklistDraftBlocked,
  checklistDraftChange,
  checklistTree,
  classifyChecklistError,
  type ChecklistNode,
} from "./checklist.logic";

const item = (id: string, overrides: Partial<ListItem> = {}): ListItem => ({
  id,
  text: `Item ${id}`,
  state: "open",
  owner: "agent",
  createdAt: "2026-01-01T00:00:00.000Z",
  doneAt: null,
  details: "",
  parentId: null,
  links: [],
  ...overrides,
});

const outline = (nodes: ReadonlyArray<ChecklistNode>): string[] =>
  nodes.flatMap((node) => [
    `${"  ".repeat(node.depth)}${node.item.id}${node.context ? " (context)" : ""}`,
    ...outline(node.children),
  ]);

describe("checklistTree", () => {
  const items = [
    item("root"),
    item("child", { parentId: "root", owner: "you" }),
    item("grandchild", { parentId: "child", state: "done" }),
    item("orphan", { parentId: "removed" }),
  ];

  it("nests items under their parents and shows an orphan as a root", () => {
    expect(outline(checklistTree(items, { filter: "all", showClosed: true }))).toEqual([
      "root",
      "  child",
      "    grandchild",
      "orphan",
    ]);
  });

  it("hides closed items unless asked", () => {
    expect(outline(checklistTree(items, { filter: "all", showClosed: false }))).toEqual([
      "root",
      "  child",
      "orphan",
    ]);
  });

  it("keeps an unmatched ancestor as context for a matching item", () => {
    expect(outline(checklistTree(items, { filter: "mine", showClosed: false }))).toEqual([
      "root (context)",
      "  child",
    ]);
    expect(outline(checklistTree(items, { filter: "agents", showClosed: true }))).toEqual([
      "root",
      "  child (context)",
      "    grandchild",
      "orphan",
    ]);
  });

  it("stops at a parent cycle instead of recursing forever", () => {
    const cyclic = [item("a"), item("b", { parentId: "c" }), item("c", { parentId: "b" })];
    expect(outline(checklistTree(cyclic, { filter: "all", showClosed: true }))).toEqual(["a"]);
  });
});

describe("checklistDraftChange", () => {
  const base = item("edit", { text: "Ship it", details: "Notes", owner: "agent" });

  it("sends only the fields an edit changed", () => {
    expect(
      checklistDraftChange(
        { kind: "edit", item: base },
        { text: "Ship it", details: "Notes", owner: "you" },
      ),
    ).toEqual({ id: "edit", owner: "you" });
  });

  it("sends nothing for an edit that changes nothing", () => {
    expect(
      checklistDraftChange(
        { kind: "edit", item: base },
        { text: " Ship it ", details: "Notes", owner: "agent" },
      ),
    ).toBeNull();
  });

  it("adds a new item under its parent with single-line text", () => {
    expect(
      checklistDraftChange(
        { kind: "add", parent: base },
        { text: "First\nline ", details: "", owner: "you" },
      ),
    ).toEqual({ text: "First line", owner: "you", parentId: "edit" });
  });
});

describe("checklistDraftBlocked", () => {
  const base = item("edit", { text: "Ship it" });

  it("allows saving when only another item changed", () => {
    expect(
      checklistDraftBlocked({ kind: "edit", item: base }, [
        base,
        item("other", { state: "done" }),
      ]),
    ).toBeNull();
  });

  it("blocks an edit whose item changed or was removed elsewhere", () => {
    expect(
      checklistDraftBlocked({ kind: "edit", item: base }, [{ ...base, text: "Renamed" }]),
    ).toContain("changed elsewhere");
    expect(checklistDraftBlocked({ kind: "edit", item: base }, [])).toContain("removed");
  });

  it("blocks adding under a parent that was removed", () => {
    expect(checklistDraftBlocked({ kind: "add", parent: base }, [])).toContain("removed");
    expect(checklistDraftBlocked({ kind: "add", parent: null }, [])).toBeNull();
  });
});

describe("classifyChecklistError", () => {
  it("names a revision conflict and a lost permission", () => {
    expect(
      classifyChecklistError(new ThreadWorkspaceError({ code: "conflict", message: "Stale." }))
        .kind,
    ).toBe("conflict");
    expect(
      classifyChecklistError(
        new EnvironmentAuthorizationError({
          message: "Denied.",
          requiredScope: AuthOrchestrationOperateScope,
        }),
      ).kind,
    ).toBe("denied");
    expect(classifyChecklistError(new Error("Disk full.")).message).toBe("Disk full.");
  });
});
