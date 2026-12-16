import { ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  COMPOSER_ROW_LABEL_MIN_PX,
  COMPOSER_ROW_PRIORITY,
  type ComposerRowItemMeasurement,
  type ComposerRowItemWidth,
  composerRowItemWidth,
  hasRelatedChats,
  resolveComposerRowHiddenIds,
  summarizeComposerRowAgents,
} from "./composerRowItems";

// A leaving item between the pull request and the branch in leave order.
const SPARE_PRIORITY = 30;

// On-screen order: spare, location, branch, diff, agents. Gaps of 4 and a 24 px menu.
const items: ReadonlyArray<ComposerRowItemWidth> = [
  { id: "spare", priority: SPARE_PRIORITY, natural: 100, minimum: 100 },
  { id: "location", priority: null, natural: 200, minimum: 90 },
  { id: "branch", priority: COMPOSER_ROW_PRIORITY.branch, natural: 150, minimum: 70 },
  { id: "diff", priority: null, natural: 60, minimum: 60 },
  { id: "agents", priority: null, natural: 70, minimum: 70 },
];
// Every item at its minimum, each followed by a gap, then the menu.
const minimumRowWidth = 100 + 90 + 70 + 60 + 70 + 5 * 4 + 24;

function hiddenAt(availableWidth: number, previousHiddenIds: ReadonlyArray<string> = []) {
  return resolveComposerRowHiddenIds({
    items,
    availableWidth,
    gap: 4,
    menuWidth: 24,
    menuHasOwnRows: true,
    previousHiddenIds,
  });
}

describe("resolveComposerRowHiddenIds", () => {
  it("keeps every item while shortened labels still fit", () => {
    expect(hiddenAt(minimumRowWidth)).toEqual([]);
  });

  it("moves spare to the menu first, then branch", () => {
    expect(hiddenAt(minimumRowWidth - 1)).toEqual(["spare"]);
    expect(hiddenAt(minimumRowWidth - 104)).toEqual(["spare"]);
    expect(hiddenAt(minimumRowWidth - 105)).toEqual(["spare", "branch"]);
  });

  it("never moves location, diff or agents, however narrow the row", () => {
    expect(hiddenAt(50)).toEqual(["spare", "branch"]);
  });

  it("keeps Tools in the row while spare can leave instead", () => {
    const withTools = [
      ...items,
      { id: "tools", priority: COMPOSER_ROW_PRIORITY.tools, natural: 50, minimum: 50 },
    ];
    expect(
      resolveComposerRowHiddenIds({
        items: withTools,
        availableWidth: minimumRowWidth,
        gap: 4,
        menuWidth: 24,
        menuHasOwnRows: true,
        previousHiddenIds: [],
      }),
    ).toEqual(["spare"]);
  });

  it("keeps branch and automation visible down to 400 px and moves whole chips below that", () => {
    // The full row in its on-screen order; chips and Tools never shorten.
    const fullRow: ReadonlyArray<ComposerRowItemWidth> = [
      ...items,
      { id: "tools", priority: COMPOSER_ROW_PRIORITY.tools, natural: 50, minimum: 50 },
      {
        id: "pull-request",
        priority: COMPOSER_ROW_PRIORITY.pullRequest,
        natural: 40,
        minimum: 40,
      },
      { id: "automation", priority: COMPOSER_ROW_PRIORITY.automation, natural: 80, minimum: 80 },
    ];
    const fullWidth = minimumRowWidth + 50 + 40 + 80 + 3 * 4;
    const hiddenIn = (availableWidth: number) =>
      resolveComposerRowHiddenIds({
        items: fullRow,
        availableWidth,
        gap: 4,
        menuWidth: 24,
        menuHasOwnRows: true,
        previousHiddenIds: [],
      });
    expect(hiddenIn(fullWidth)).toEqual([]);
    expect(hiddenIn(fullWidth - 1)).toEqual(["pull-request"]);
    expect(hiddenIn(fullWidth - 44)).toEqual(["pull-request"]);
    expect(hiddenIn(fullWidth - 45)).toEqual(["pull-request", "spare"]);
    expect(hiddenIn(fullWidth - 148)).toEqual(["pull-request", "spare"]);
    expect(hiddenIn(fullWidth - 149)).toEqual(["pull-request", "spare", "tools"]);
    expect(hiddenIn(400)).toEqual(["pull-request", "spare", "tools"]);
    expect(hiddenIn(399)).toEqual(["pull-request", "spare", "branch"]);
    expect(hiddenIn(fullWidth - 222)).toEqual(["pull-request", "spare", "branch"]);
    expect(hiddenIn(fullWidth - 223)).toEqual(["pull-request", "spare", "branch", "automation"]);
    expect(hiddenIn(fullWidth - 306)).toEqual(["pull-request", "spare", "branch", "automation"]);
    expect(hiddenIn(50)).toEqual(["pull-request", "spare", "branch", "automation", "tools"]);
  });

  it("needs extra room before bringing an item back from the menu", () => {
    expect(hiddenAt(minimumRowWidth, ["spare"])).toEqual(["spare"]);
    expect(hiddenAt(minimumRowWidth + 15, ["spare"])).toEqual(["spare"]);
    expect(hiddenAt(minimumRowWidth + 16, ["spare"])).toEqual([]);
  });

  it("reserves room for an empty menu only once an item leaves into it", () => {
    // Without the menu, the last item needs no trailing gap.
    const withoutMenu = minimumRowWidth - 24 - 4;
    const hiddenWithoutMenuRows = (availableWidth: number) =>
      resolveComposerRowHiddenIds({
        items,
        availableWidth,
        gap: 4,
        menuWidth: 24,
        menuHasOwnRows: false,
        previousHiddenIds: [],
      });
    expect(hiddenWithoutMenuRows(withoutMenu)).toEqual([]);
    expect(hiddenWithoutMenuRows(withoutMenu - 1)).toEqual(["spare"]);
    // The spare leaves and the menu appears: 104 freed, 28 taken back.
    expect(hiddenWithoutMenuRows(minimumRowWidth - 104)).toEqual(["spare"]);
    expect(hiddenWithoutMenuRows(minimumRowWidth - 105)).toEqual(["spare", "branch"]);
  });

  it("ignores items that are not in the row", () => {
    expect(
      resolveComposerRowHiddenIds({
        items: items.filter((item) => item.id !== "spare"),
        availableWidth: minimumRowWidth - 1,
        gap: 4,
        menuWidth: 24,
        menuHasOwnRows: true,
        previousHiddenIds: ["spare"],
      }),
    ).toEqual([]);
  });
});

describe("composerRowItemWidth", () => {
  // A shrinking item the row squeezed to 0 px: its icon and padding overflow the box, and its
  // label renders at 0 px.
  const squeezed = (
    id: string,
    priority: number | null,
    labelText: number,
  ): ComposerRowItemMeasurement => ({
    id,
    priority,
    shrinks: true,
    rendered: 0,
    content: 26,
    labels: [{ text: labelText, rendered: 0 }],
  });
  const fixed = (id: string, priority: number | null, width: number) =>
    ({
      id,
      priority,
      shrinks: false,
      rendered: width,
      content: Math.floor(width),
      labels: [],
    }) satisfies ComposerRowItemMeasurement;

  it("counts an item squeezed to 0 px at its content and shortened labels", () => {
    expect(composerRowItemWidth(squeezed("branch", COMPOSER_ROW_PRIORITY.branch, 150))).toEqual({
      id: "branch",
      priority: COMPOSER_ROW_PRIORITY.branch,
      natural: 26 + 150,
      minimum: 26 + COMPOSER_ROW_LABEL_MIN_PX,
    });
  });

  it("leaves out an item with nothing to show", () => {
    expect(
      composerRowItemWidth({
        id: "spare",
        priority: SPARE_PRIORITY,
        shrinks: false,
        rendered: 0,
        content: 0,
        labels: [],
      }),
    ).toBeNull();
  });

  it("moves the chips and the branch to the menu when the shrinking items were squeezed to 0 px", () => {
    // The thread row at 320 px: the chips, details and the menu filled the row, so flex layout
    // gave location and branch nothing.
    const measured = [
      squeezed("location", null, 160),
      squeezed("branch", COMPOSER_ROW_PRIORITY.branch, 150),
      fixed("pull-request", COMPOSER_ROW_PRIORITY.pullRequest, 57.3),
      fixed("automation", COMPOSER_ROW_PRIORITY.automation, 135.1),
      fixed("details", null, 32),
    ].flatMap((measurement) => composerRowItemWidth(measurement) ?? []);
    expect(
      resolveComposerRowHiddenIds({
        items: measured,
        availableWidth: 276,
        gap: 4,
        menuWidth: 32,
        menuHasOwnRows: true,
        previousHiddenIds: [],
      }),
    ).toEqual(["pull-request", "branch", "automation"]);
  });
});

describe("summarizeComposerRowAgents", () => {
  it("is null for a thread that never delegated", () => {
    expect(summarizeComposerRowAgents(undefined)).toBeNull();
    expect(summarizeComposerRowAgents([])).toBeNull();
  });

  it("leads with the working count while any child works", () => {
    expect(
      summarizeComposerRowAgents([
        { status: "running" },
        { status: "pending" },
        { status: "failed" },
        { status: "completed" },
      ]),
    ).toMatchObject({
      tone: "working",
      label: "2 working",
      count: 2,
      description: "Agents: 2 working, 1 failed, 1 done",
    });
  });

  it("names a failure once nothing works", () => {
    expect(
      summarizeComposerRowAgents([{ status: "failed" }, { status: "completed" }]),
    ).toMatchObject({ tone: "failed", label: "1 failed", count: 1 });
  });

  it("counts completed children as done", () => {
    expect(
      summarizeComposerRowAgents([{ status: "completed" }, { status: "completed" }]),
    ).toMatchObject({ tone: "idle", label: "2 done", description: "Agents: 2 done" });
  });

  it("calls children that ended without completing past, not done", () => {
    expect(summarizeComposerRowAgents([{ status: "cancelled" }])).toMatchObject({
      tone: "idle",
      done: 0,
      past: 1,
      label: "1 past",
      description: "Agents: 1 past",
    });
    expect(
      summarizeComposerRowAgents([
        { status: "completed" },
        { status: "interrupted" },
        { status: "cancelled" },
      ]),
    ).toMatchObject({ label: "3 past", description: "Agents: 1 done, 2 past" });
  });
});

describe("hasRelatedChats", () => {
  const SELF = ThreadId.make("self");
  const shell = (
    id: string,
    parentThreadId: string | null,
    lineage: { relationshipToParent?: "fork" | "subagent"; sideChat?: true } = {},
  ) => ({
    id: ThreadId.make(id),
    forkedFrom: null,
    lineage: {
      rootThreadId: ThreadId.make("root"),
      parentThreadId: parentThreadId === null ? null : ThreadId.make(parentThreadId),
      relationshipToParent: lineage.relationshipToParent ?? null,
      ...(lineage.sideChat ? { sideChat: true } : {}),
    },
  });
  it.each([
    { name: "no relation", shells: [shell("self", null)], expected: false },
    {
      name: "a parent",
      shells: [shell("self", "root", { relationshipToParent: "fork" })],
      expected: true,
    },
    {
      name: "the thread that delegated it",
      shells: [shell("self", "root", { relationshipToParent: "subagent" })],
      expected: true,
    },
    {
      name: "a fork",
      shells: [shell("self", null), shell("fork", "self", { relationshipToParent: "fork" })],
      expected: true,
    },
    {
      name: "a side chat",
      shells: [shell("self", null), shell("side", "self", { sideChat: true })],
      expected: true,
    },
    {
      name: "only delegated agents",
      shells: [shell("self", null), shell("child", "self", { relationshipToParent: "subagent" })],
      expected: false,
    },
    {
      name: "only another thread's child",
      shells: [shell("self", null), shell("other", "elsewhere")],
      expected: false,
    },
  ])("is $expected for a thread with $name", ({ shells, expected }) => {
    expect(hasRelatedChats(SELF, shells)).toBe(expected);
  });
});
