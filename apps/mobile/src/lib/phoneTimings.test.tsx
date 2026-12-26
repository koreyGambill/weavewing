import { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { installPhoneTimings, PhoneTimings } from "./phoneTimings";

const mocks = vi.hoisted(() => ({
  conditions: { focused: true, active: true, settings: {} as object | null },
  command: vi.fn(),
  navigated: undefined as (() => void) | undefined,
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (_atom: unknown, select: (value: unknown) => unknown) =>
    select(mocks.conditions.settings),
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => mocks.conditions.focused }));
vi.mock("@weave/client-runtime/state/runtime", () => ({ runAtomCommand: mocks.command }));
vi.mock("../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("../state/server", () => ({
  serverEnvironment: { settingsValueAtom: () => Atom.make(null), recordPhoneTiming: "record" },
}));
vi.mock("./appState", () => ({ useAppActive: () => mocks.conditions.active }));
vi.mock("./rootNavigation", () => ({
  rootNavigationRef: {
    addListener: (_type: string, listener: () => void) => {
      mocks.navigated = listener;
      return () => {};
    },
  },
}));

type Report = (list: { readonly getEntries: () => ReadonlyArray<object> }) => void;
let report: Report = () => {};
const observe = vi.fn();
class Observer {
  constructor(callback: Report) {
    report = callback;
  }
  observe = observe;
  disconnect() {}
}

afterEach(() => {
  vi.unstubAllGlobals();
  mocks.command.mockReset();
});

function setup() {
  const request = vi.fn();
  vi.stubGlobal("PerformanceObserver", Observer);
  vi.stubGlobal("fetch", request);
  const clock = vi.spyOn(performance, "now").mockReturnValue(1_000);
  const stop = installPhoneTimings();
  const root = createRoot(document.createElement("div"));
  let props: ComponentProps<typeof PhoneTimings> = {
    environmentId: EnvironmentId.make("one"),
    threadKey: "a",
    connected: true,
    loaded: undefined,
    empty: false,
  };
  const render = (next: Partial<typeof props> & Partial<typeof mocks.conditions> = {}) => {
    const { focused, active, settings, ...rest } = next;
    mocks.conditions = {
      focused: focused ?? mocks.conditions.focused,
      active: active ?? mocks.conditions.active,
      settings: settings ?? mocks.conditions.settings,
    };
    props = { ...props, ...rest };
    act(() => root.render(<PhoneTimings {...props} />));
  };
  return {
    request,
    render,
    at: (time: number) => clock.mockReturnValue(time),
    tap: (startTime: number) =>
      report({
        getEntries: () => [{ entryType: "event", name: "touchend", startTime, duration: 200 }],
      }),
    sent: () => mocks.command.mock.calls.splice(0).map(([, , target]) => target),
    [Symbol.dispose]() {
      act(() => root.unmount());
      stop();
      clock.mockRestore();
    },
  };
}
const on = { focused: true, active: true, connected: true, settings: { recordPhoneTimings: true } };

it.each([
  ["the app leaves the front", { active: false }],
  ["another screen covers the thread", { focused: false }],
  ["the server disconnects", { connected: false }],
  ["the user turns it off", { settings: { recordPhoneTimings: false } }],
])("drops what was measured before %s, also when it starts again", (_when, off) => {
  using phone = setup();
  mocks.navigated?.();
  phone.render(on);
  phone.at(2_000);
  phone.render(off);
  phone.tap(1_500);
  phone.render({ loaded: "resumed", empty: true });
  phone.at(3_000);
  phone.render(on);
  phone.tap(1_500);
  phone.tap(2_500);
  expect(phone.sent()).toEqual([]);
  phone.tap(3_100);
  expect(phone.sent()).toHaveLength(1);
});

it("tells only the thread's own server, over its connection, and counts an empty thread", () => {
  using phone = setup();
  mocks.navigated?.();
  phone.at(1_100);
  phone.render(on);
  phone.at(1_400);
  phone.render({ loaded: "snapshot", empty: true });
  const input = {
    name: "mobile.thread.open",
    startedAgoMs: 400,
    durationMs: 400,
    loaded: "snapshot",
  };
  expect(phone.sent()).toEqual([{ environmentId: "one", input }]);
  expect(phone.request).not.toHaveBeenCalled();
});

it("measures nothing for a server without the setting", () => {
  using phone = setup();
  phone.render({ ...on, settings: {} });
  phone.at(2_000);
  phone.tap(1_500);
  expect(phone.sent()).toEqual([]);
});

it("keeps every error away from the app", () => {
  vi.stubGlobal("PerformanceObserver", undefined);
  expect(() => installPhoneTimings()()).not.toThrow();
  observe.mockImplementationOnce(() => {
    throw new Error("Unsupported");
  });
  vi.stubGlobal("PerformanceObserver", Observer);
  expect(() => installPhoneTimings()()).not.toThrow();
  using phone = setup();
  phone.render(on);
  phone.at(2_000);
  mocks.command.mockImplementation(() => {
    throw new Error("No runtime");
  });
  expect(() => phone.tap(1_500)).not.toThrow();
});
