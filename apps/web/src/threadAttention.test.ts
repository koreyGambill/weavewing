import { EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import {
  readThreadAttention,
  visibleThreadTab,
  showThreadAttention,
  subscribeThreadAttention,
} from "./threadAttention";
import { applyTileAction, syncTileLayout } from "./threadTileLayout";

const isThreadVisible = (...args: Parameters<typeof visibleThreadTab>) =>
  visibleThreadTab(...args) !== null;

it("recognizes only displayed conversations across tiles, Focus, floating panes and documents", () => {
  const host = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("host") };
  const child = { ...host, threadId: ThreadId.make("child") };
  const initial = syncTileLayout(undefined, [], ["side-chat:child", "files"], "files", true);
  const visible = (ref = host, layout = initial, documentVisible = true, route = host) =>
    isThreadVisible(ref, route, layout, documentVisible);
  expect(visible()).toBe(true);
  expect(visible(child)).toBe(false);
  expect(visible(host, initial, false)).toBe(false);
  expect(isThreadVisible(host, null, initial, true)).toBe(false);
  expect(visible({ ...host, environmentId: EnvironmentId.make("remote") })).toBe(false);
  const split = applyTileAction(initial, {
    type: "activate",
    groupId: "panels-group",
    tabId: "side-chat:child",
  });
  expect(visible(child, split)).toBe(true);
  const floating = applyTileAction(split, {
    type: "float-group",
    groupId: "panels-group",
    rect: { x: 0.5, y: 0, width: 0.4, height: 0.5 },
  });
  expect(visible(child, floating)).toBe(true);
  expect(visible(host, floating)).toBe(true);
  const maximized = applyTileAction(floating, { type: "maximize", groupId: "panels-group" });
  expect(visible(child, maximized)).toBe(true);
  expect(visible(host, maximized)).toBe(false);
  const underFloating = applyTileAction(floating, {
    type: "maximize",
    groupId: "conversation-group",
  });
  expect(visible(child, underFloating)).toBe(true);
  const paired = applyTileAction(
    applyTileAction(split, { type: "maximize", groupId: "conversation-group" }),
    { type: "show-beside", groupId: "panels-group" },
  );
  expect(visible(host, paired)).toBe(true);
  expect(visible(child, paired)).toBe(true);
});

it("recognizes a related thread by its environment as well as its thread id", () => {
  const host = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("host") };
  const linked = { environmentId: EnvironmentId.make("linked"), threadId: host.threadId };
  const tab = "related-thread:linked:host";
  const tiled = syncTileLayout(undefined, [], [tab, "files"], tab, true);
  expect(isThreadVisible(linked, host, tiled, true)).toBe(true);
  expect(
    isThreadVisible(
      { ...linked, environmentId: EnvironmentId.make("elsewhere") },
      host,
      tiled,
      true,
    ),
  ).toBe(false);
  const hidden = applyTileAction(tiled, {
    type: "activate",
    groupId: "panels-group",
    tabId: "files",
  });
  expect(isThreadVisible(linked, host, hidden, true)).toBe(false);
  const primaryFocused = applyTileAction(tiled, {
    type: "focus",
    groupId: "conversation-group",
  });
  expect(isThreadVisible(linked, host, primaryFocused, true, true)).toBe(false);
});

it("expires after one second and replaces a burst without an older timer clearing the new glyph", () => {
  vi.useFakeTimers();
  const unsubscribe = subscribeThreadAttention(vi.fn());
  try {
    const first = { threadId: ThreadId.make("first"), seed: 1, title: "First thread" };
    const second = { threadId: ThreadId.make("second"), seed: 2, title: "Second thread" };
    showThreadAttention(first);
    expect(readThreadAttention()).toMatchObject(first);
    vi.advanceTimersByTime(600);
    showThreadAttention(second);
    vi.advanceTimersByTime(400);
    expect(readThreadAttention()).toMatchObject(second);
    vi.advanceTimersByTime(599);
    expect(readThreadAttention()).toMatchObject(second);
    vi.advanceTimersByTime(1);
    expect(readThreadAttention()).toBeNull();
    showThreadAttention({ ...first, presentation: "pane" });
    vi.advanceTimersByTime(749);
    expect(readThreadAttention()).toMatchObject(first);
    vi.advanceTimersByTime(1);
    expect(readThreadAttention()).toBeNull();
    showThreadAttention(first);
    unsubscribe();
    expect(readThreadAttention()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    unsubscribe();
    vi.useRealTimers();
  }
});
