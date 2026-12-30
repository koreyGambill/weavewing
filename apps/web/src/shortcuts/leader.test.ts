import { expect, it, vi } from "vite-plus/test";
import {
  compileResolvedKeybindingsConfig,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@weave/shared/keybindings";
import { createLeaderHandler } from "./leader";

const event = (key: string, ctrlKey = false, repeat = false, timeStamp = 0) => ({
  key,
  timeStamp,
  ctrlKey,
  repeat,
  altKey: false,
  metaKey: false,
  shiftKey: false,
});

it.each(["Linux", "Win32", "MacIntel"])(
  "handles timeout, cancellation and double-tap passthrough on %s",
  (platform) => {
    vi.useFakeTimers();
    using stack = new DisposableStack();
    stack.defer(() => vi.useRealTimers());
    let keybindings = DEFAULT_RESOLVED_KEYBINDINGS;
    const changed = vi.fn();
    const handler = createLeaderHandler({
      keybindings: () => keybindings,
      platform: () => platform,
      changed,
    });
    stack.defer(handler.cancel);
    handler.handle(event("Control", true));
    expect(handler.handle(event("a", true, false, 200))).toBe("prefix");
    expect(changed).toHaveBeenLastCalledWith(true);
    expect(handler.handle(event("a", true, true))).toBe("prefix");
    expect(handler.handle(event("a", true))).toBe("passthrough");
    expect(changed).toHaveBeenLastCalledWith(false);
    expect(handler.handle(event("a", true))).toBe("prefix");
    vi.advanceTimersByTime(1_000);
    expect(handler.handle(event("Shift"))).toBeNull();
    expect(handler.handle({ ...event("%"), shiftKey: true })).toBe("sequence");
    expect(handler.handle(event("a", true))).toBe("prefix");
    expect(handler.handle(event("Escape"))).toBe("cancel");
    expect(handler.handle(event("h"))).toBeNull();
    expect(handler.handle(event("a", true))).toBe("prefix");
    vi.advanceTimersByTime(1_499);
    expect(changed).toHaveBeenLastCalledWith(true);
    vi.advanceTimersByTime(1);
    expect(changed).toHaveBeenLastCalledWith(false);
    expect(handler.handle(event("h", false, false, 1_500))).toBeNull();
    expect(handler.handle(event("a", true, false, 201))).toBe("passthrough");
    expect(changed).toHaveBeenLastCalledWith(false);
    handler.releaseControl();
    expect(handler.handle(event("a", true))).toBe("passthrough");
    keybindings = compileResolvedKeybindingsConfig([
      { key: "ctrl+a", command: "keybindings.leader", when: "false" },
    ]);
    expect(handler.handle(event("a", true))).toBeNull();
    keybindings = compileResolvedKeybindingsConfig([
      { key: "ctrl+b", command: "keybindings.leader" },
    ]);
    expect(handler.handle(event("a", true))).toBeNull();
    expect(handler.handle(event("b", true))).toBe("prefix");
    handler.cancel();
    expect(handler.handle(event("h"))).toBeNull();
  },
);

it("goes by when the keys were pressed, not by when a busy app gets to them", () => {
  vi.useFakeTimers();
  using stack = new DisposableStack();
  stack.defer(() => vi.useRealTimers());
  const handler = createLeaderHandler({
    keybindings: () => DEFAULT_RESOLVED_KEYBINDINGS,
    platform: () => "Linux",
    changed: () => {},
  });
  const prefix = (at: number) => {
    handler.handle(event("Control", true, false, at));
    expect(handler.handle(event("a", true, false, at + 100))).toBe("prefix");
    // The app hangs; then its timer runs before the keys that waited.
    vi.advanceTimersByTime(4_000);
  };
  prefix(0);
  expect(handler.handle(event("h", false, false, 1_500))).toBe("sequence");
  expect(handler.handle(event("h", false, false, 1_550))).toBeNull();
  prefix(10_000);
  expect(handler.handle(event("h", false, false, 11_600))).toBeNull();
  // Leaving the window gives the prefix up for good.
  prefix(20_000);
  handler.cancel();
  expect(handler.handle(event("h", false, false, 20_500))).toBeNull();
});

it("leaves a key pressed too late to the page, also before its own timer has run", () => {
  vi.useFakeTimers();
  using stack = new DisposableStack();
  stack.defer(() => vi.useRealTimers());
  const changed = vi.fn();
  const handler = createLeaderHandler({
    keybindings: () => DEFAULT_RESOLVED_KEYBINDINGS,
    platform: () => "Linux",
    changed,
  });
  handler.handle(event("Control", true, false, 0));
  // The app got to the prefix late, so the timer started late too.
  expect(handler.handle(event("a", true, false, 100))).toBe("prefix");
  expect(handler.handle(event("h", false, false, 1_700))).toBeNull();
  expect(changed).toHaveBeenLastCalledWith(false);
});

it("abandons a pending prefix when the configured Leader is disabled or rebound", () => {
  vi.useFakeTimers();
  using stack = new DisposableStack();
  stack.defer(() => vi.useRealTimers());
  let keybindings = DEFAULT_RESOLVED_KEYBINDINGS;
  const changed = vi.fn();
  const handler = createLeaderHandler({
    keybindings: () => keybindings,
    platform: () => "Linux",
    changed,
  });
  stack.defer(handler.cancel);

  handler.handle(event("Control", true));
  expect(handler.handle(event("a", true))).toBe("prefix");
  keybindings = compileResolvedKeybindingsConfig([
    { key: "ctrl+a", command: "keybindings.leader", when: "false" },
  ]);
  expect(handler.handle(event("h"))).toBeNull();
  expect(changed).toHaveBeenLastCalledWith(false);

  keybindings = DEFAULT_RESOLVED_KEYBINDINGS;
  handler.handle(event("Control", true));
  expect(handler.handle(event("a", true))).toBe("prefix");
  keybindings = compileResolvedKeybindingsConfig([
    { key: "ctrl+b", command: "keybindings.leader" },
  ]);
  expect(handler.handle(event("b", true))).toBe("prefix");
  expect(handler.handle(event("h"))).toBe("sequence");
  expect(changed).toHaveBeenLastCalledWith(false);
});
