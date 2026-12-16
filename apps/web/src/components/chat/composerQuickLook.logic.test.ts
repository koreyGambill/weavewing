import { describe, expect, it } from "vite-plus/test";

import { quickLookToggleCloses } from "./composerLocalAreaState";
import {
  QUICK_LOOK_MIN_HEIGHT,
  quickLookExpandedHeight,
  quickLookHeightBounds,
  quickLookHeightForKey,
} from "./composerQuickLook.logic";
import { composerAgentName, composerAgentSessions } from "./composerRowItems";

describe("quickLookHeightBounds", () => {
  it("leaves room for the chat above and caps at the window share", () => {
    expect(
      quickLookHeightBounds({ viewportHeight: 1000, chatTop: 0, contentBottom: 900, chrome: 60 }),
    ).toEqual({ min: QUICK_LOOK_MIN_HEIGHT, max: 600 });
    expect(
      quickLookHeightBounds({ viewportHeight: 1000, chatTop: 200, contentBottom: 700, chrome: 60 }),
    ).toEqual({ min: QUICK_LOOK_MIN_HEIGHT, max: 280 });
  });

  it("never drops the maximum under the minimum in a short window", () => {
    expect(
      quickLookHeightBounds({ viewportHeight: 300, chatTop: 0, contentBottom: 250, chrome: 60 }),
    ).toEqual({ min: QUICK_LOOK_MIN_HEIGHT, max: QUICK_LOOK_MIN_HEIGHT });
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

it("expands from the composer's bottom to near the chat's top", () => {
  expect(quickLookExpandedHeight({ chatTop: 100, bottom: 900 })).toBe(752);
  expect(quickLookExpandedHeight({ chatTop: 0, bottom: 100 })).toBe(QUICK_LOOK_MIN_HEIGHT * 2);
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

  it("separates working, failed and other ended agents", () => {
    const sessions = composerAgentSessions([
      agent("running", "Lint"),
      agent("failed", "Build"),
      agent("completed", "Review"),
      agent("cancelled", "Docs"),
      agent("waiting", "Probe"),
    ]);
    expect(sessions.running.map(({ name }) => name)).toEqual(["Lint", "Probe"]);
    expect(sessions.failed.map(({ name }) => name)).toEqual(["Build"]);
    expect(sessions.previous.map(({ name }) => name)).toEqual(["Review", "Docs"]);
  });

  it("names an untitled agent by its prompt's first line", () => {
    expect(composerAgentName({ title: null, prompt: "  Fix the cache\nThen test" })).toBe(
      "Fix the cache",
    );
    expect(composerAgentName({ title: "  ", prompt: "" })).toBe("Agent");
    expect(composerAgentName({ title: null, prompt: "x".repeat(200) })).toHaveLength(160);
  });
});
