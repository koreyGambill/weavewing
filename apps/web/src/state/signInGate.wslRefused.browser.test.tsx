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

async function losesOnlyTheListOfWsl() {
  await using stack = new AsyncDisposableStack();
  desktop.machines = [ownMachine, wslMachine];
  localStorage.setItem(NOTES_KEY, JSON.stringify([HOST, WSL]));
  const { answer, requests } = await startBeforeSignIn(stack, refuseWsl("invalid_credential"));
  const list = page.getByRole("navigation", { name: "Threads" });
  const own = list.getByRole("button", { name: /^Thread saved/ }).first();
  const far = list.getByRole("button", { name: /^Thread far/ }).first();
  await expect.element(own).toBeVisible();
  await expect.element(far).toBeVisible();
  expect(new Set(requests)).toEqual(new Set(["/api/auth/session"]));

  answer("confirmed");
  await expect.element(far).not.toBeInTheDocument();
  await expect.element(own).toBeVisible();
  expect(localStorage.getItem(NOTES_KEY)).toBe(JSON.stringify([HOST]));
}

// Live, as the saved list carries the time.
it.live("takes only the list of WSL away when WSL refuses, and keeps no note of it", () =>
  Effect.gen(function* () {
    yield* saveList(HOST, ["saved"]);
    yield* saveList(WSL, ["far"]);
    yield* Effect.acquireDisposable(
      Effect.sync(() => installFakeEnvironment([threadWithHistory("saved", 1)])),
    );
    yield* Effect.promise(losesOnlyTheListOfWsl);
  }).pipe(Effect.provide(ConnectionStorage.layer)),
);
