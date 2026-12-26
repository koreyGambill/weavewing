import { EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { installClientTimings, useThreadOpenTiming, useThreadShownTiming } from "./clientTimings";

const mocks = vi.hoisted(() => ({
  appState: undefined as ((state: string) => void) | undefined,
  paired: [] as Array<string>,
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
vi.mock("../connection/catalog", () => ({
  environmentCatalog: {
    get catalogValueAtom() {
      return Atom.make({ entries: new Map(mocks.paired.map((id) => [id, {}])) });
    },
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
class Observer {
  observe = observe;
  disconnect() {}
}

function Thread({ environmentId, id }: { readonly environmentId: string; readonly id: string }) {
  useThreadOpenTiming(EnvironmentId.make(environmentId), id, "resumed");
  useThreadShownTiming(id, true);
  return null;
}

/** Opens a thread, puts the app in the background and returns where its time was sent. */
function sentTo(environmentId: string, id: string) {
  const request = vi.fn(() => Promise.resolve(new Response()));
  vi.stubGlobal("PerformanceObserver", Observer);
  vi.stubGlobal("fetch", request);
  const stop = installClientTimings();
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Thread environmentId={environmentId} id={id} />));
  mocks.appState?.("background");
  act(() => root.unmount());
  stop();
  return request.mock.calls.map(([url]: ReadonlyArray<unknown>) => url);
}

it("only leaves the timings out when the phone cannot measure", () => {
  vi.stubGlobal("PerformanceObserver", undefined);
  expect(() => installClientTimings()()).not.toThrow();
  observe.mockImplementationOnce(() => {
    throw new Error("Unsupported");
  });
  vi.stubGlobal("PerformanceObserver", Observer);
  expect(() => installClientTimings()()).not.toThrow();
});

it("sends times to the first paired server only, and never those of another one's threads", () => {
  mocks.paired = ["first", "second"];
  mocks.connected = new Set(["first", "second"]);
  expect(sentTo("first", "a")).toEqual([
    "https://first.example.test/api/observability/v1/local-traces",
  ]);
  expect(sentTo("second", "b")).toEqual([]);
  mocks.connected = new Set(["second"]);
  expect(sentTo("first", "c")).toEqual([]);
  // Not later either, once the server is back.
  mocks.connected = new Set(["first"]);
  expect(sentTo("second", "d")).toEqual([]);
});
