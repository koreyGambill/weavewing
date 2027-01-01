import {
  desktop,
  HOST,
  NOTES_KEY,
  ownMachine,
  refuseWsl,
  WSL,
  wslMachine,
} from "../../test/earlyStartDesktop";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import * as ConnectionStorage from "~/connection/storage";
import { stopHoldingOthers } from "~/environments/primary/earlyStart";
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

async function holdsOnlyThisComputerBack() {
  await using stack = new AsyncDisposableStack();
  desktop.machines = [ownMachine, wslMachine];
  localStorage.setItem(NOTES_KEY, JSON.stringify([HOST, WSL]));
  // The desktop app has no token before its server is up, and every request to it waits for one.
  let serverUp = (_: string) => {};
  const token = new Promise<string>((resolve) => (serverUp = resolve));
  desktop.token = () => token;
  const { answer, requests, connect } = await startBeforeSignIn(
    stack,
    refuseWsl("invalid_credential"),
  );
  const list = page.getByRole("navigation", { name: "Threads" });
  const saved = list.getByRole("button", { name: /^Thread saved/ }).first();
  await saved.click();
  await expect.element(page.getByRole("button", { name: "Signing in" })).toBeDisabled();
  expect(requests.some((path) => path.startsWith("http://wsl.test"))).toBe(false);

  // What happens after 15 seconds without an answer; signInGate.test.ts has the time.
  stopHoldingOthers();
  await expect.element(page.getByText("Windows isn't answering yet. Still trying.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Show error" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Windows isn't answering yet" }))
    .toBeDisabled();
  // WSL no longer waits, and this computer does.
  await expect
    .poll(() => requests.some((path) => path.startsWith("http://wsl.test")), { timeout: 5_000 })
    .toBe(true);
  await expect.element(saved).toBeVisible();
  // Also when the desktop app reports a server, as WSL's.
  desktop.reportReady();
  await vi.waitFor(() =>
    expect(
      requests.filter((path) => path === "http://wsl.test/oauth/token").length,
    ).toBeGreaterThan(0),
  );
  expect(connect).not.toHaveBeenCalled();
  expect(requests.filter((path) => path.startsWith("/") && !path.startsWith("/api/auth/"))).toEqual(
    [],
  );

  serverUp("token");
  answer("confirmed");
  await expect.poll(() => connect.mock.calls.length, { timeout: 5_000 }).toBeGreaterThan(0);
  await expect.element(page.getByRole("button", { name: "Show error" })).not.toBeInTheDocument();
  await expect.element(saved).toBeVisible();
}

// Live, as the saved list carries the time.
it.live(
  "keeps the list, and lets the others connect while this computer is asked for the sign-in only",
  () =>
    Effect.gen(function* () {
      yield* saveList(HOST, ["saved", "second"]);
      yield* saveList(WSL, ["far"]);
      yield* Effect.acquireDisposable(
        Effect.sync(() => installFakeEnvironment([threadWithHistory("saved", 1)])),
      );
      yield* Effect.promise(holdsOnlyThisComputerBack);
    }).pipe(Effect.provide(ConnectionStorage.layer)),
);
