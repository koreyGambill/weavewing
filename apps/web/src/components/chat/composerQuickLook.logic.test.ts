import { describe, expect, it } from "vite-plus/test";

import { quickLookToggleCloses } from "./composerLocalAreaState";
import {
  QUICK_LOOK_MIN_HEIGHT,
  quickLookContentMaxHeight,
  quickLookExpandedHeight,
  quickLookHeightBounds,
  quickLookHeightForKey,
} from "./composerQuickLook.logic";
import {
  composerAgentName,
  composerAgentSessions,
  filterComposerAgentHistory,
} from "./composerRowItems";

describe("quickLookHeightBounds", () => {
  it("leaves room for the chat above and caps at the chat's share", () => {
    expect(
      quickLookHeightBounds({ chatHeight: 1000, chatTop: 0, contentBottom: 900, chrome: 60 }),
    ).toEqual({ min: QUICK_LOOK_MIN_HEIGHT, max: 600 });
    expect(
      quickLookHeightBounds({ chatHeight: 1000, chatTop: 200, contentBottom: 700, chrome: 60 }),
    ).toEqual({ min: QUICK_LOOK_MIN_HEIGHT, max: 280 });
  });

  it("caps at the chat pane's share, not the window's", () => {
    // A 600 px tile: its share, 360 px, binds before the room the chat above leaves.
    expect(
      quickLookHeightBounds({ chatHeight: 600, chatTop: 0, contentBottom: 590, chrome: 30 }),
    ).toEqual({ min: QUICK_LOOK_MIN_HEIGHT, max: 360 });
  });

  it("shrinks under the minimum rather than pushing its header out of a cramped pane", () => {
    // A tall draft leaves 50 px above the content for chat and header.
    const bounds = quickLookHeightBounds({
      chatHeight: 300,
      chatTop: 0,
      contentBottom: 250,
      chrome: 40,
    });
    expect(bounds).toEqual({ min: 50, max: 50 });
  });
});

describe("quickLookContentMaxHeight", () => {
  const bounds = { min: QUICK_LOOK_MIN_HEIGHT, max: 300 };
  it("fits content up to the default cap within the bounds", () => {
    expect(quickLookContentMaxHeight(null, 2000, bounds)).toBe(300);
    expect(quickLookContentMaxHeight(null, 500, bounds)).toBe(200);
  });

  it("clamps a stored height to today's bounds", () => {
    expect(quickLookContentMaxHeight(480, 2000, bounds)).toBe(300);
    expect(quickLookContentMaxHeight(150, 2000, bounds)).toBe(150);
  });
});

describe("quickLookHeightForKey", () => {
  const bounds = { min: 96, max: 400 };
  it("steps, jumps to the ends and clamps", () => {
    expect(quickLookHeightForKey("ArrowUp", 200, bounds)).toBe(232);
    expect(quickLookHeightForKey("ArrowDown", 100, bounds)).toBe(96);
    expect(quickLookHeightForKey("PageUp", 380, bounds)).toBe(400);
    expect(quickLookHeightForKey("Home", 200, bounds)).toBe(96);
    expect(quickLookHeightForKey("End", 200, bounds)).toBe(400);
  });

  it("leaves other keys alone", () => {
    expect(quickLookHeightForKey("Enter", 200, bounds)).toBeNull();
  });
});

it("expands from the composer's bottom to near the chat's top, never past it", () => {
  expect(quickLookExpandedHeight({ chatTop: 100, bottom: 900 })).toBe(752);
  expect(quickLookExpandedHeight({ chatTop: 0, bottom: 220 })).toBe(QUICK_LOOK_MIN_HEIGHT * 2);
  expect(quickLookExpandedHeight({ chatTop: 0, bottom: 100 })).toBe(100);
});

describe("quickLookToggleCloses", () => {
  it("closes the same kind, and a tab only when that tab is showing", () => {
    expect(quickLookToggleCloses(null, "agents", null)).toBe(false);
    expect(quickLookToggleCloses({ kind: "agents", tab: "failed" }, "agents", null)).toBe(true);
    expect(quickLookToggleCloses({ kind: "context", tab: null }, "context", "Tools")).toBe(false);
    expect(quickLookToggleCloses({ kind: "context", tab: "Tools" }, "context", "Tools")).toBe(true);
    expect(quickLookToggleCloses({ kind: "goals", tab: null }, "agents", null)).toBe(false);
  });
});

describe("composerAgentSessions", () => {
  const agent = (status: string, title: string | null, prompt = "") =>
    ({ status, title, prompt }) as never;

  it("separates working agents from every ended one, failed included", () => {
    const sessions = composerAgentSessions([
      agent("running", "Lint"),
      agent("failed", "Build"),
      agent("completed", "Review"),
      agent("cancelled", "Docs"),
      agent("waiting", "Probe"),
    ]);
    expect(sessions.running.map(({ name }) => name)).toEqual(["Lint", "Probe"]);
    expect(sessions.history.map(({ name }) => name)).toEqual(["Build", "Review", "Docs"]);
  });

  it("filters history by outcome and by a search of the names together", () => {
    const { history } = composerAgentSessions([
      agent("failed", "Build the app"),
      agent("completed", "Review the build"),
      agent("cancelled", "Docs"),
      agent("interrupted", "Build docs"),
      agent("idle", "Idle probe"),
    ]);
    const names = (outcome: never, query = "") =>
      filterComposerAgentHistory(history, { outcome, query }).map(({ name }) => name);
    expect(names("all" as never)).toHaveLength(5);
    expect(names("failed" as never)).toEqual(["Build the app"]);
    expect(names("stopped" as never)).toEqual(["Docs", "Build docs"]);
    expect(names("completed" as never)).toEqual(["Review the build"]);
    expect(names("all" as never, "  BUILD ")).toEqual([
      "Build the app",
      "Review the build",
      "Build docs",
    ]);
    expect(names("stopped" as never, "build")).toEqual(["Build docs"]);
    expect(names("failed" as never, "docs")).toEqual([]);
  });

  it("names an untitled agent by its prompt's first line", () => {
    expect(composerAgentName({ title: null, prompt: "  Fix the cache\nThen test" })).toBe(
      "Fix the cache",
    );
    expect(composerAgentName({ title: "  ", prompt: "" })).toBe("Agent");
    expect(composerAgentName({ title: null, prompt: "x".repeat(200) })).toHaveLength(160);
  });
});
