import {
  acceptWsl,
  desktop,
  HOST,
  NOTES_KEY,
  ownMachine,
  WSL,
  wslMachine,
} from "../../test/earlyStartDesktop";
import { type Profile, ProfileId } from "@weave/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import * as ConnectionStorage from "~/connection/storage";
import { stopHoldingOthers } from "~/environments/primary/earlyStart";
import { getClientSettings, updateClientSettings } from "~/hooks/useSettings";
import { openProfileOfWindow } from "~/profiles/openProfileOfWindow";
import { saveList, startBeforeSignIn } from "../../test/earlyStart";
import {
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";

const PROFILES: ReadonlyArray<Profile> = [
  { id: ProfileId.make("work"), name: "Work", symbol: "briefcase", color: "indigo", first: true },
  {
    id: ProfileId.make("personal"),
    name: "Personal",
    symbol: "home",
    color: "emerald",
    first: false,
  },
];
const OWN_SETTINGS = "weave:client-settings:profile:personal:v1";

// As an earlier run left it, before any module reads which profile the window has open.
vi.hoisted(() => {
  const open = { open: "personal", further: "personal", last: {} };
  sessionStorage.setItem("weave:open-profile:v1", JSON.stringify(open));
});

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

async function keepsPersonalOpen() {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => {
    sessionStorage.clear();
    localStorage.clear();
  });
  localStorage.setItem("weave:profiles:v1", JSON.stringify(PROFILES));
  localStorage.setItem(OWN_SETTINGS, JSON.stringify({ fontSizeCode: 15 }));
  desktop.machines = [ownMachine, wslMachine];
  localStorage.setItem(NOTES_KEY, JSON.stringify([HOST, WSL]));
  const { answer, connect } = await startBeforeSignIn(stack, acceptWsl(WSL));
  const contacted = () => new Set(connect.mock.calls.map(([entry]) => entry.target.environmentId));
  await expect.element(page.getByRole("group", { name: "Profiles" })).toBeVisible();
  expect(getClientSettings().fontSizeCode).toBe(15);

  // The sign-in is slow, so WSL goes ahead. It knows no profiles and hears of none.
  stopHoldingOthers();
  await expect.poll(contacted, { timeout: 5_000 }).toEqual(new Set([WSL]));
  expect([WSL, HOST].map(openProfileOfWindow)).toEqual([null, null]);
  // What the user changes meanwhile is Personal's. (This desktop app never stores it.)
  void updateClientSettings({ fontSizeCode: 16 });
  expect(getClientSettings().fontSizeCode).toBe(16);

  answer("confirmed");
  await expect.poll(contacted, { timeout: 5_000 }).toEqual(new Set([WSL, HOST]));
  await expect.poll(() => openProfileOfWindow(HOST)).toBe("personal");
  expect(openProfileOfWindow(WSL)).toBeNull();
  expect(getClientSettings().fontSizeCode).toBe(16);
}

// Live, as the saved list carries the time.
it.live("keeps the window's profile while only this computer waits for its sign-in", () =>
  Effect.gen(function* () {
    yield* saveList(HOST, ["saved", "second"]);
    yield* Effect.acquireDisposable(
      Effect.sync(() =>
        installFakeEnvironment([threadWithHistory("saved", 1)], { profiles: PROFILES }),
      ),
    );
    yield* Effect.promise(keepsPersonalOpen);
  }).pipe(Effect.provide(ConnectionStorage.layer)),
);
