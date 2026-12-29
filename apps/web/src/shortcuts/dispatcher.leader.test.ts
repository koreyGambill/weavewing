import type { KeybindingCommand } from "@weave/contracts";
import {
  compileResolvedKeybindingsConfig,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@weave/shared/keybindings";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

// Only what the dispatcher reads of the page; the real one is in dispatcher.browser.test.ts.
class FakeElement {
  constructor(private readonly matches: readonly string[]) {}
  closest(selector: string) {
    return this.matches.some((part) => selector.split(/,\s*/).includes(part)) ? this : null;
  }
}
const textField = new FakeElement(["textarea"]);
const terminal = new FakeElement(["textarea", "[data-terminal-owner]"]);
const page = new FakeElement([]);

type Pressed = Partial<
  Pick<KeyboardEvent, "ctrlKey" | "shiftKey" | "altKey" | "repeat" | "isComposing">
>;

let keyWindow: EventTarget;
let clock: number;
const ran: KeybindingCommand[] = [];

/** Presses a key at `target` and says whether the target gets it, as text does. */
function press(target: FakeElement, key: string, pressed: Pressed = {}) {
  const event = new Event("keydown", { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    target: { value: target },
    timeStamp: { value: clock },
    ...Object.fromEntries(
      Object.entries({
        key,
        code: "",
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        ...pressed,
      }).map(([name, value]) => [name, { value }]),
    ),
  });
  keyWindow.dispatchEvent(event);
  return !event.defaultPrevented;
}

function leader(target: FakeElement, key = "a") {
  press(target, "Control", { ctrlKey: true });
  expect(press(target, key, { ctrlKey: true })).toBe(false);
}

async function install(keybindings = DEFAULT_RESOLVED_KEYBINDINGS, declines = false) {
  const { registerCommands, isLeaderWaiting } = await import("./dispatcher");
  const run = (command: KeybindingCommand) => () => {
    ran.push(command);
    return !declines;
  };
  registerCommands({}, { capture: true, keybindings: () => keybindings });
  registerCommands(
    {
      "workspace.tile.closeTab": run("workspace.tile.closeTab"),
      "workspace.tile.newTab": run("workspace.tile.newTab"),
      "terminal.dropdownExpand": run("terminal.dropdownExpand"),
    },
    { keybindings: () => keybindings },
  );
  return isLeaderWaiting;
}

beforeEach(() => {
  vi.resetModules();
  ran.length = 0;
  clock = 0;
  keyWindow = new EventTarget();
  vi.stubGlobal("window", keyWindow);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { activeElement: null }));
  vi.stubGlobal("navigator", { platform: "Linux", userAgent: "", maxTouchPoints: 0 });
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("HTMLElement", FakeElement);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it.each<[string, string, Pressed]>([
  ["a letter", "c", {}],
  ["a capital letter", "S", { shiftKey: true }],
  ["a letter typed with AltGr", "@", { ctrlKey: true, altKey: true }],
  ["a dead key", "Dead", {}],
  ["Enter", "Enter", {}],
  ["Backspace", "Backspace", {}],
  ["Ctrl+X, though X alone closes the tab,", "x", { ctrlKey: true }],
])("types %s that has no command after the leader, and stops waiting", async (_name, key, how) => {
  const waiting = await install();
  leader(textField);
  expect(waiting()).toBe(true);
  expect(press(textField, key, how)).toBe(true);
  expect(waiting()).toBe(false);
  // The next key is ordinary text too, also one that has a command after the leader.
  expect(press(textField, "x")).toBe(true);
  expect(ran).toEqual([]);
});

it("runs a command after the leader in a text field, and types nothing even when it declines", async () => {
  await install();
  leader(textField);
  expect(press(textField, "x")).toBe(false);
  leader(textField);
  expect(press(textField, "Shift", { shiftKey: true })).toBe(true);
  expect(press(textField, "M", { shiftKey: true })).toBe(false);
  expect(ran).toEqual(["workspace.tile.closeTab", "terminal.dropdownExpand"]);

  vi.resetModules();
  keyWindow = new EventTarget();
  vi.stubGlobal("window", keyWindow);
  await install(DEFAULT_RESOLVED_KEYBINDINGS, true);
  leader(textField);
  expect(press(textField, "x")).toBe(false);
});

it("passes a second Ctrl+A on, to select the text, and types what follows", async () => {
  const waiting = await install();
  leader(textField);
  expect(press(textField, "a", { ctrlKey: true })).toBe(true);
  expect(waiting()).toBe(false);
  expect(press(textField, "x")).toBe(true);
  expect(ran).toEqual([]);
});

it("follows another leader and the person's own keys after it", async () => {
  await install(
    compileResolvedKeybindingsConfig([
      { key: "ctrl+b", command: "keybindings.leader" },
      { key: "leader c", command: "workspace.tile.newTab" },
      { key: "leader x", command: "workspace.tile.closeTab", when: "false" },
    ]),
  );
  leader(textField, "b");
  expect(press(textField, "c")).toBe(false);
  expect(ran).toEqual(["workspace.tile.newTab"]);
  leader(textField, "b");
  expect(press(textField, "x")).toBe(true);
  expect(ran).toHaveLength(1);
});

it("stops waiting when a composed letter begins", async () => {
  const waiting = await install();
  leader(textField);
  expect(press(textField, "Process", { isComposing: true })).toBe(true);
  expect(waiting()).toBe(false);
});

it.each([
  ["the page", page],
  ["a terminal", terminal],
])("still swallows a key without a command after the leader in %s", async (_name, target) => {
  const waiting = await install();
  leader(target);
  expect(press(target, "c")).toBe(false);
  expect(waiting()).toBe(false);
});
