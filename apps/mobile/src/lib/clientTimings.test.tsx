import { EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { installClientTimings, useThreadOpenTiming, useThreadShownTiming } from "./clientTimings";

const mocks = vi.hoisted(() => ({
  appState: undefined as ((state: string) => void) | undefined,
  recording: new Set<string>(),
  connected: new Set<string>(),
}));
vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_type: string, listener: (state: string) => void) => {
      mocks.appState = listener;
      return { remove: () => undefined };
    },
  },
}));
vi.mock("./uuid", () => ({ randomHex: (bytes: number) => "ab".repeat(bytes) }));
vi.mock("../state/atom-registry", () => ({ appAtomRegistry: AtomRegistry.make() }));
vi.mock("../state/server", () => ({
  serverEnvironment: {
    // An older server's settings do not have it.
    settingsValueAtom: (id: string) =>
      Atom.make(mocks.recording.has(id) ? { recordPhoneTimings: true } : {}),
  },
}));
vi.mock("../state/session", () => ({
  environmentSession: {
    preparedConnectionValueAtom: (id: string) =>
      Atom.make(
        mocks.connected.has(id)
          ? Option.some({
              httpBaseUrl: `https://${id}.example.test`,
              httpAuthorization: { _tag: "Bearer", token: `${id}-token` },
            })
          : Option.none(),
      ),
  },
}));

afterEach(() => vi.unstubAllGlobals());

const observe = vi.fn();
let report: ((list: { readonly getEntries: () => ReadonlyArray<object> }) => void) | undefined;
class Observer {
  constructor(callback: typeof report) {
    report = callback;
  }
  observe = observe;
  disconnect() {}
}

function Thread({ environmentId, id }: { readonly environmentId: string; readonly id: string }) {
  useThreadOpenTiming(EnvironmentId.make(environmentId), id, "resumed");
  useThreadShownTiming(id, true);
  return null;
}

const wait = { entryType: "event", name: "touchend", startTime: 1, duration: 500 };

/** Opens a thread, taps slowly, puts the app in the background and returns where times were sent. */
function sentTo(environmentId: string, id: string, meanwhile = () => {}) {
  const request = vi.fn((_url: string) => Promise.resolve(new Response()));
  vi.stubGlobal("PerformanceObserver", Observer);
  vi.stubGlobal("fetch", request);
  const stop = installClientTimings();
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Thread environmentId={environmentId} id={id} />));
  report?.({ getEntries: () => [wait] });
  meanwhile();
  mocks.appState?.("background");
  act(() => root.unmount());
  stop();
  return request.mock.calls.map(([url]) => url);
}

it("only leaves the timings out when the phone cannot measure", () => {
  vi.stubGlobal("PerformanceObserver", undefined);
  expect(() => installClientTimings()()).not.toThrow();
  observe.mockImplementationOnce(() => {
    throw new Error("Unsupported");
  });
  vi.stubGlobal("PerformanceObserver", Observer);
  expect(() => installClientTimings()()).not.toThrow();
  mocks.recording = mocks.connected = new Set(["one"]);
  const broken = () => vi.stubGlobal("fetch", undefined);
  expect(() => sentTo("one", "a", broken)).not.toThrow();
});

it("sends a thread's times to its own server, and only while that server records them", () => {
  const one = "https://one.example.test/api/observability/v1/local-traces";
  const two = "https://two.example.test/api/observability/v1/local-traces";
  mocks.connected = new Set(["one", "two"]);
  mocks.recording = new Set(["one"]);
  expect(sentTo("one", "a")).toEqual([one]);
  expect(sentTo("two", "b")).toEqual([]);
  mocks.recording = new Set(["one", "two"]);
  expect(sentTo("two", "c")).toEqual([two]);
  // Turned off, or disconnected, before anything was sent: nothing goes out, not later either.
  expect(sentTo("one", "d", () => mocks.recording.delete("one"))).toEqual([]);
  mocks.recording.add("one");
  expect(sentTo("one", "e", () => mocks.connected.delete("one"))).toEqual([]);
  mocks.connected.add("one");
  expect(sentTo("two", "f")).toEqual([two]);
});
