import {
  acceptWsl,
  desktop,
  HOST,
  NOTES_KEY,
  ownMachine,
  wslMachine,
} from "../../test/earlyStartDesktop";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { environmentCatalog } from "~/connection/catalog";
import * as ConnectionStorage from "~/connection/storage";
import { stopHoldingOthers } from "~/environments/primary/earlyStart";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { saveList, startBeforeSignIn } from "../../test/earlyStart";
import {
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

async function holdsThisComputerBackByAnyAddress() {
  await using stack = new AsyncDisposableStack();
  // An address that the desktop app takes for WSL's, where this computer's own server answers.
  const { expectedEnvironmentId: _, ...other } = wslMachine;
  desktop.machines = [ownMachine, other];
  localStorage.setItem(NOTES_KEY, JSON.stringify([HOST]));
  let serverUp = (_: string) => {};
  const token = new Promise<string>((resolve) => (serverUp = resolve));
  desktop.token = () => token;
  const { answer, requests, connect } = await startBeforeSignIn(stack, acceptWsl(HOST));
  const list = page.getByRole("navigation", { name: "Threads" });
  await expect.element(list.getByRole("button", { name: /^Thread saved/ }).first()).toBeVisible();

  stopHoldingOthers();
  // The address is registered under this computer's identity, with a token of its own.
  await expect
    .poll(() => requests.includes("http://wsl.test/oauth/token"), { timeout: 5_000 })
    .toBe(true);
  await expect
    .poll(() => {
      const entry = appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.get(HOST);
      return entry?.target._tag === "BearerConnectionTarget" && entry.starting !== true;
    })
    .toBe(true);
  desktop.reportReady();
  expect(connect).not.toHaveBeenCalled();

  serverUp("token");
  answer("confirmed");
  await expect.poll(() => connect.mock.calls.length, { timeout: 5_000 }).toBeGreaterThan(0);
}

// Live, as the saved list carries the time.
it.live("opens no connection to this computer by another address before its sign-in", () =>
  Effect.gen(function* () {
    yield* saveList(HOST, ["saved", "second"]);
    yield* Effect.acquireDisposable(
      Effect.sync(() => installFakeEnvironment([threadWithHistory("saved", 1)])),
    );
    yield* Effect.promise(holdsThisComputerBackByAnyAddress);
  }).pipe(Effect.provide(ConnectionStorage.layer)),
);
