import { createMemoryHistory } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { Persistence } from "@weave/client-runtime/platform";
import {
  type DesktopBridge,
  type DesktopEnvironmentBootstrap,
  EnvironmentId,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  ProfileId,
  type ProfileList,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import * as ConnectionStorage from "~/connection/storage";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { rememberProfiles } from "~/profiles/profiles";
import { getRouter } from "~/router";
import {
  installFakeEnvironment,
  shellSnapshot,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const WSL = EnvironmentId.make("environment-wsl");
const PROFILES: ProfileList = [
  { id: ProfileId.make("work"), name: "Work", symbol: "briefcase", color: "indigo", first: true },
  { id: ProfileId.make("home"), name: "Home", symbol: "home", color: "emerald", first: false },
];

const primary: DesktopEnvironmentBootstrap = {
  id: PRIMARY_LOCAL_ENVIRONMENT_ID,
  label: "Windows",
  httpBaseUrl: window.location.origin,
  wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
};
const starting: DesktopEnvironmentBootstrap = {
  id: "wsl:Ubuntu",
  label: "WSL (Ubuntu)",
  runningDistro: null,
  httpBaseUrl: null,
  wsBaseUrl: null,
  expectedEnvironmentId: WSL,
};

/** Leaves on the device what an earlier run saved of WSL, one thread of it in another profile. */
const saveList = Effect.gen(function* () {
  const cache = yield* Persistence.EnvironmentCacheStore;
  yield* Effect.addFinalizer(() => Effect.ignore(cache.clear(WSL)));
  using _wsl = installFakeEnvironment(
    ["saved", "moved"].map((name) => threadWithHistory(name, 1)),
    { profiles: PROFILES },
  );
  const { snapshot } = shellSnapshot();
  yield* cache.saveShell(WSL, {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === "moved" ? { ...thread, homeProfileId: PROFILES[1]!.id } : thread,
    ),
  });
});

async function showsTheSavedList() {
  await using stack = new AsyncDisposableStack();
  const settings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(settings));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  rememberProfiles(PROFILES);
  stack.defer(() => rememberProfiles([]));
  let backends = [primary, starting];
  const bridge: Partial<DesktopBridge> = {
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBearerToken: async () => "token",
    getLocalEnvironmentBootstraps: () => backends,
  };
  // The rest of the desktop app stays silent: no events and no answers, and none of its parts.
  const silent = (name: string) => () => (name.startsWith("on") ? () => {} : new Promise(() => {}));
  vi.stubGlobal(
    "desktopBridge",
    new Proxy(bridge, {
      get: (known, name: string) =>
        !(name in known) && /^(on|get|set|sync)[A-Z]/.test(name)
          ? silent(name)
          : Reflect.get(known, name),
    }),
  );
  stack.defer(() => void vi.unstubAllGlobals());

  await page.viewport(1440, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/settings/general"] }));
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));

  const list = page.getByRole("navigation", { name: "Threads" });
  const row = () =>
    document.querySelector<HTMLElement>(
      `li[data-thread-item="${CSS.escape(scopedThreadKey(scopeThreadRef(WSL, "saved" as never)))}"]`,
    );
  await vi.waitFor(() => expect(row()).not.toBeNull());
  await expect.element(list.getByRole("button", { name: /^Thread moved/ })).not.toBeInTheDocument();

  const note = page.getByText(/^WSL \(Ubuntu\) is starting · list from \d/);
  await expect.element(note).toBeVisible();
  // It takes no room, so no row moves when it comes or goes.
  expect(note.element().parentElement?.offsetHeight).toBe(0);

  // Gone without another machine in its place, as when WSL cannot start.
  backends = [primary];
  await expect.element(note).not.toBeInTheDocument();
  expect(row()).toBeNull();
}

// Live, as the saved list carries the time.
it.live("shows a starting machine's saved threads of the open profile, and says so", () =>
  Effect.gen(function* () {
    yield* saveList;
    yield* Effect.acquireDisposable(
      Effect.sync(() =>
        installFakeEnvironment([threadWithHistory("windows", 1)], { profiles: PROFILES }),
      ),
    );
    yield* Effect.promise(showsTheSavedList);
  }).pipe(Effect.provide(ConnectionStorage.layer)),
);
