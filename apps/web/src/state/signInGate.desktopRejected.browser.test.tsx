import { desktop, HOST, NOTES_KEY } from "../../test/earlyStartDesktop";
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

async function losesTheListOnceTheDesktopAppIsRejected() {
  await using stack = new AsyncDisposableStack();
  let reject = (_: Error) => {};
  let answer = (_: string | null) => {};
  desktop.token = () => new Promise((_, fail) => (reject = fail));
  const { connect } = await startBeforeSignIn(stack);
  const saved = page
    .getByRole("navigation", { name: "Threads" })
    .getByRole("button", { name: /^Thread saved/ })
    .first();
  await expect.element(saved).toBeVisible();

  // The desktop app could not reach its server. That refuses nothing, and the page asks again.
  const askedAgain = new Promise<void>((resolve) => {
    desktop.token = () => {
      resolve();
      return new Promise((succeed) => (answer = succeed));
    };
  });
  reject(new Error("Failed to create the local desktop bearer session."));
  await askedAgain;
  await expect.element(saved).toBeVisible();
  expect(localStorage.getItem(NOTES_KEY)).toContain(HOST);

  desktop.token = async () => null;
  answer(null);
  await expect.element(saved).not.toBeInTheDocument();
  expect(localStorage.getItem(NOTES_KEY)).toBeNull();
  expect(connect).not.toHaveBeenCalled();
}

// Live, as the saved list carries the time.
it.live("takes the list away when the server rejects the desktop app, not when it only fails", () =>
  Effect.gen(function* () {
    yield* saveList(HOST, ["saved", "second"]);
    yield* Effect.acquireDisposable(
      Effect.sync(() => installFakeEnvironment([threadWithHistory("saved", 1)])),
    );
    yield* Effect.promise(losesTheListOnceTheDesktopAppIsRejected);
  }).pipe(Effect.provide(ConnectionStorage.layer)),
);
