import { describe, expect, it, vi } from "vite-plus/test";

import { BearerConnectionTarget } from "@weave/client-runtime/connection";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@weave/contracts";

import {
  clampDropdownTerminalHeight,
  dropdownTerminalMoveTargets,
  dropdownTerminalNewSessionEnvironment,
  dropdownTerminalTabAt,
  dropdownTerminalTarget,
  dropdownTerminalToFocus,
  nextDropdownTerminalSessionName,
  orderDropdownTerminalEnvironments,
  restoreDropdownTerminalTabs,
} from "./dropdownTerminal.logic";
import { desktopLocalConnectionId } from "./connection/desktopLocal";
import type { RightPanelSurface } from "./rightPanelStore";
import type { ThreadTileLayout } from "./threadTileLayout";

const terminal = (id: string): RightPanelSurface => ({
  id: `terminal:${id}`,
  kind: "terminal",
  resourceId: id,
});

const layout: ThreadTileLayout = {
  root: {
    kind: "split",
    id: "split",
    axis: "horizontal",
    ratio: 0.5,
    first: {
      kind: "group",
      id: "left",
      tabs: ["terminal:a", "terminal:b"],
      activeTabId: "terminal:b",
    },
    second: { kind: "group", id: "right", tabs: ["new-tab:x"], activeTabId: "new-tab:x" },
  },
  focusedGroupId: "left",
  maximizedGroupId: null,
};

describe("dropdownTerminalToFocus", () => {
  it.each([
    ["the focused tile's active terminal", layout, ["a", "b"], "b"],
    [
      "another tile's active terminal when the focused one is choosing",
      { ...layout, focusedGroupId: "right" },
      ["a", "b"],
      "b",
    ],
    ["none, so a new one starts", layout, [], null],
  ] as const)("picks %s", (_, current, ids, expected) => {
    expect(dropdownTerminalToFocus(current, ids.map(terminal))).toBe(expected);
  });
});

describe("clampDropdownTerminalHeight", () => {
  it.each([
    [40, 900, 160],
    [500, 900, 500],
    [2000, 900, 820],
    [300, 200, 160],
  ])("clamps %d in a %dpx window to %d", (height, viewport, expected) => {
    expect(clampDropdownTerminalHeight(height, viewport)).toBe(expected);
  });
});

describe("drop-down machine locality", () => {
  const primary = EnvironmentId.make("windows");
  const wsl = EnvironmentId.make("wsl");
  it.each([
    [primary, "paired", false, false],
    [wsl, desktopLocalConnectionId("wsl:Ubuntu"), true, false],
    [wsl, "paired-wsl", true, true],
    [wsl, desktopLocalConnectionId("wsl:Ubuntu"), false, true],
  ] as const)(
    "classifies %s (%s) with desktop mode %s",
    (environmentId, connectionId, desktop, external) => {
      const label = "Machine";
      const entry = { target: new BearerConnectionTarget({ environmentId, connectionId, label }) };
      expect(
        dropdownTerminalTarget({ environmentId, label, entry }, primary, desktop).external,
      ).toBe(external);
    },
  );
});

describe("dropdownTerminalMoveTargets", () => {
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const thread = (
    environmentId: EnvironmentId,
    id: string,
    updatedAt: string,
    archivedAt: string | null = null,
  ) => ({
    environmentId,
    id: ThreadId.make(id),
    title: id,
    worktreePath: `/worktrees/${id}`,
    archivedAt,
    updatedAt,
  });
  const threads = [
    thread(local, "old", "2026-01-01"),
    thread(local, "shown", "2026-01-02"),
    thread(local, "archived", "2026-01-05", "2026-01-06"),
    thread(local, "recent", "2026-01-04"),
    thread(remote, "elsewhere", "2026-01-07"),
  ];

  it("lists the shown thread first, then the machine's recent unarchived threads", () => {
    const targets = dropdownTerminalMoveTargets({
      environmentId: local,
      shownThreadRef: scopeThreadRef(local, ThreadId.make("shown")),
      threads,
    });
    expect(targets.map((target) => [target.title, target.shown, target.reason])).toEqual([
      ["shown", true, null],
      ["recent", false, null],
      ["old", false, null],
    ]);
    expect(targets[0]?.worktreePath).toBe("/worktrees/shown");
  });

  it("keeps a shown thread on another machine listed but unavailable", () => {
    const targets = dropdownTerminalMoveTargets({
      environmentId: local,
      shownThreadRef: scopeThreadRef(remote, ThreadId.make("elsewhere")),
      threads,
    });
    expect(targets.map((target) => [target.title, target.reason])).toEqual([
      ["elsewhere", "On another machine"],
      ["recent", null],
      ["shown", null],
      ["old", null],
    ]);
  });
});

describe("drop-down tabs", () => {
  const remote = { environmentId: "remote", label: "Build machine", external: true };

  it("restores saved tabs that still key a drop-down, once each", () => {
    using _random = vi.spyOn(Math, "random").mockReturnValue(0);
    expect(
      restoreDropdownTerminalTabs([
        {
          id: "dropdown-terminal",
          name: "main",
          target: remote,
          accent: "#ae2137",
          terminalThemes: { "terminal-one": "ember", invalid: false },
          workspaces: [
            { id: "dropdown-terminal", label: "Tab 1" },
            { id: "dropdown-terminal-workspace", label: "Tab 2", themeId: "cyber" },
          ],
          activeWorkspaceId: "dropdown-terminal-workspace",
        },
        { id: "dropdown-terminal-2", name: "  ", target: { environmentId: "" } },
        { id: "dropdown-terminal-2", name: "duplicate", target: null },
        { id: "thread-1", name: "a thread", target: remote },
        "garbage",
      ]),
    ).toEqual([
      {
        id: "dropdown-terminal",
        name: "main",
        target: remote,
        accent: "#ae2137",
        terminalThemes: { "terminal-one": "ember" },
        workspaces: [
          { id: "dropdown-terminal", label: "Tab 1" },
          { id: "dropdown-terminal-workspace", label: "Tab 2", themeId: "cyber" },
        ],
        activeWorkspaceId: "dropdown-terminal-workspace",
      },
      { id: "dropdown-terminal-2", name: "amber-arch", target: null },
    ]);
    expect(restoreDropdownTerminalTabs([{ id: "thread-1" }])).toBeNull();
    expect(restoreDropdownTerminalTabs(undefined)).toBeNull();
    expect(restoreDropdownTerminalTabs([])).toEqual([]);
  });

  it("generates an unused two-word name and preserves names on restore", () => {
    using _random = vi.spyOn(Math, "random").mockReturnValue(0);
    const saved = [
      { id: "dropdown-terminal", name: null, target: remote },
      { id: "dropdown-terminal-2", name: "amber-arch", target: null },
    ];
    const restored = restoreDropdownTerminalTabs(saved)!;
    expect(restored.map(({ name }) => name)).toEqual(["amber-basin", "amber-arch"]);
    expect(nextDropdownTerminalSessionName(restored)).toBe("amber-brook");
    expect(restoreDropdownTerminalTabs(restored.toReversed())?.map(({ name }) => name)).toEqual([
      "amber-arch",
      "amber-basin",
    ]);
  });

  it("jumps by position, with 9 always the last tab", () => {
    const tabs = ["a", "b", "c"].map((id) => ({ id, name: null, target: null }));
    expect(dropdownTerminalTabAt(tabs, 2)?.id).toBe("b");
    expect(dropdownTerminalTabAt(tabs, 4)).toBeNull();
    expect(dropdownTerminalTabAt(tabs, 9)?.id).toBe("c");
  });
});

describe("dropdownTerminalNewSessionEnvironment", () => {
  const choice = (id: string, external: boolean, unavailable: string | null = null) => ({
    target: { environmentId: EnvironmentId.make(id), label: id, external },
    unavailable,
  });
  const windows = choice("windows", false);
  const wsl = choice("wsl", false);
  const server = choice("server", true);
  const pick = (choices: ReadonlyArray<ReturnType<typeof choice>>, active: string | null) =>
    dropdownTerminalNewSessionEnvironment(
      choices,
      active === null ? null : EnvironmentId.make(active),
    )?.target.environmentId ?? null;

  it("opens on the active session's environment, even a second one on this computer", () => {
    expect(pick([windows, wsl, server], "wsl")).toBe("wsl");
    expect(pick([windows, wsl, server], "server")).toBe("server");
  });

  it("falls back to this computer, then anywhere, when the active one cannot open a terminal", () => {
    const wslDown = choice("wsl", false, "No starting directory");
    expect(pick([server, windows, wslDown], "wsl")).toBe("windows");
    expect(pick([server, windows], null)).toBe("windows");
    expect(pick([server, windows], "gone")).toBe("windows");
    expect(pick([server, choice("windows", false, "Terminal permission required")], null)).toBe(
      "server",
    );
  });

  it("finds nothing when no environment can open a terminal", () => {
    expect(pick([], null)).toBeNull();
    expect(pick([choice("wsl", false, "No starting directory")], "wsl")).toBeNull();
  });

  it("orders this computer's environments first and keeps each group's order", () => {
    const other = choice("laptop", true);
    expect(
      orderDropdownTerminalEnvironments([server, windows, other, wsl]).map(
        ({ target }) => target.environmentId,
      ),
    ).toEqual(["windows", "wsl", "server", "laptop"]);
  });
});
