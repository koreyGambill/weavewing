import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { Persistence } from "@weave/client-runtime/platform";
import {
  type DesktopBridge,
  type DesktopEnvironmentBootstrap,
  EnvironmentId,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  ProfileId,
  type ProfileList,
  ThreadId,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import * as ConnectionStorage from "~/connection/storage";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { rememberProfiles } from "~/profiles/profiles";
import { revealQuestionReference } from "~/components/chat/questionReferenceReveal";
import { toastManager } from "~/components/ui/toast";
import {
  forgetConfirmedSignIn,
  rememberConfirmedSignIn,
} from "~/environments/primary/confirmedSignIns";
import { environmentCatalog } from "~/connection/catalog";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { offlineOutbox } from "~/state/offlineOutbox";
import {
  installFakeEnvironment,
  projectionOf,
  serverConfig,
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
/** One for each test: the page keeps the machines of an earlier one. */
const AWAY = EnvironmentId.make("environment-away");
const WRITTEN = EnvironmentId.make("environment-written");
const PROFILES: ProfileList = [
  { id: ProfileId.make("work"), name: "Work", symbol: "briefcase", color: "indigo", first: true },
  { id: ProfileId.make("home"), name: "Home", symbol: "home", color: "emerald", first: false },
  {
    id: ProfileId.make("windows"),
    name: "Windows only",
    symbol: "star",
    color: "amber",
    first: false,
  },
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
const saveList = Effect.fnUntraced(function* (wsl: EnvironmentId) {
  const cache = yield* Persistence.EnvironmentCacheStore;
  yield* Effect.addFinalizer(() => Effect.ignore(cache.clear(wsl)));
  const threads = ["saved", "moved", "unread"].map((name) => threadWithHistory(name, 1));
  using _wsl = installFakeEnvironment(threads, { profiles: PROFILES });
  const { snapshot } = shellSnapshot();
  yield* cache.saveShell(wsl, {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === "moved" ? { ...thread, homeProfileId: PROFILES[1]!.id } : thread,
    ),
  });
  yield* cache.saveServerConfig(wsl, serverConfig());
  yield* cache.saveThread(wsl, {
    snapshotSequence: snapshot.snapshotSequence,
    projection: projectionOf(threads[0]!),
  });
});

/** Starts the app beside a WSL that is still starting. */
async function startApp(stack: AsyncDisposableStack, wsl: EnvironmentId) {
  const settings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(settings));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  rememberProfiles(PROFILES);
  stack.defer(() => rememberProfiles([]));
  let backends = [primary, { ...starting, expectedEnvironmentId: wsl }];
  const bridge: Partial<DesktopBridge> = {
    getLocalEnvironmentEnabled: () => true,
    getWindowZoomFactor: () => 1,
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
  rememberConfirmedSignIn(wsl);
  stack.defer(() => forgetConfirmedSignIn(wsl));

  await page.viewport(1440, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  // The page asks for its machines every three seconds, and shows those of the last test until then.
  const startingMachines = () =>
    [...appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries]
      .filter(([, entry]) => entry.starting)
      .map(([environmentId]) => environmentId);
  await expect.poll(startingMachines, { timeout: 7_000 }).toEqual([wsl]);
  return (next: Array<DesktopEnvironmentBootstrap>) => {
    backends = next;
  };
}

async function showsTheSavedList() {
  await using stack = new AsyncDisposableStack();
  await startApp(stack, WSL);

  const list = page.getByRole("navigation", { name: "Threads" });
  const saved = list.getByRole("button", { name: /^Thread saved/ }).first();
  await expect.element(saved).toBeVisible();
  await expect.element(list.getByRole("button", { name: /^Thread moved/ })).not.toBeInTheDocument();

  const note = page.getByText(/^starting, list from \d/);
  await expect.element(note).toBeVisible();
  // It takes no room, so no row moves when it comes or goes.
  expect(note.element().closest<HTMLElement>("[role=status]")?.offsetHeight).toBe(0);

  // A profile that shows none of the machine's threads has nothing to say about it.
  const profiles = page.getByRole("group", { name: "Profiles" });
  await profiles.getByRole("button", { name: "Windows only" }).click();
  await expect.element(list.getByRole("button", { name: /^Thread windows/ }).first()).toBeVisible();
  await expect.element(note).not.toBeInTheDocument();
  await profiles.getByRole("button", { name: "Work" }).click();
  await expect.element(note).toBeVisible();
}

/** A message written while the machine starts, and then the machine goes, as when WSL cannot start. */
async function keepsAnEarlyMessage() {
  await using stack = new AsyncDisposableStack();
  const setBackends = await startApp(stack, WRITTEN);
  const list = page.getByRole("navigation", { name: "Threads" });
  const saved = list.getByRole("button", { name: /^Thread saved/ }).first();
  await saved.click();
  await expect.element(page.getByText("WSL (Ubuntu) is starting")).toBeVisible();
  await expect.element(page.getByText("saved: question 0")).toBeVisible();
  await page.getByRole("textbox", { name: "Message Thread saved" }).click();
  await userEvent.keyboard("Written early");
  await page.getByRole("button", { name: "Queue until connected" }).click();
  await expect.element(page.getByText("Queued locally; sends when connected")).toBeVisible();
  // The text stays in the box until it is delivered, and cannot be queued a second time.
  await expect
    .element(page.getByRole("button", { name: "Message already queued locally" }))
    .toBeDisabled();
  await page.getByRole("textbox", { name: "Message Thread saved" }).click();
  await userEvent.keyboard("{Enter}");
  expect(offlineOutbox.getSnapshot()).toHaveLength(1);

  setBackends([primary]);
  await expect.element(saved).not.toBeInTheDocument();
  await expect.element(page.getByText("WSL (Ubuntu) is not available")).toBeVisible();
  await expect.element(page.getByText("saved: question 0")).toBeVisible();
  await expect.element(page.getByText("Syncing messages...")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Cancel queued message" }).click();
  await expect
    .element(page.getByRole("button", { name: "WSL (Ubuntu) is not available" }))
    .toBeDisabled();
}

/** A thread that this device has no messages of, on a machine that then goes. */
async function saysThatItCannotLoad() {
  await using stack = new AsyncDisposableStack();
  const setBackends = await startApp(stack, AWAY);
  const toast = stack.use(vi.spyOn(toastManager, "add"));
  await page
    .getByRole("navigation", { name: "Threads" })
    .getByRole("button", { name: /^Thread unread/ })
    .first()
    .click();
  await expect.element(page.getByText("This thread loads when it's ready.")).toBeVisible();
  setBackends([primary]);
  await expect.element(page.getByText("This thread loads when it's back.")).toBeVisible();
  revealQuestionReference(scopeThreadRef(AWAY, ThreadId.make("unread")), "Q1", "question-1");
  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "This can't be loaded right now" }),
    ),
  );
}

// Live, as the saved list carries the time.
it.live.each([
  [
    "shows a starting machine's saved threads of the open profile, and says so",
    WSL,
    showsTheSavedList,
  ],
  ["keeps a message that was written early when its machine goes", WRITTEN, keepsAnEarlyMessage],
  ["says that a thread cannot load while its machine is gone", AWAY, saysThatItCannotLoad],
] as const)("%s", ([, wsl, check]) =>
  Effect.gen(function* () {
    yield* saveList(wsl);
    yield* Effect.acquireDisposable(
      Effect.sync(() =>
        installFakeEnvironment(
          [{ ...threadWithHistory("windows", 1), shell: { homeProfileId: PROFILES[2]!.id } }],
          { profiles: PROFILES },
        ),
      ),
    );
    yield* Effect.promise(check);
  }).pipe(Effect.provide(ConnectionStorage.layer)),
);
