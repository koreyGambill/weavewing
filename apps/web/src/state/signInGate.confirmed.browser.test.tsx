import { HOST, NOTES_KEY } from "../../test/earlyStartDesktop";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { connectPairing } from "~/connection/onboarding";
import * as ConnectionStorage from "~/connection/storage";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { saveList, startBeforeSignIn } from "../../test/earlyStart";
import {
  dispatchedCommands,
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

async function readsBeforeTheSignIn() {
  await using stack = new AsyncDisposableStack();
  const slide = stack.use(vi.spyOn(HTMLLIElement.prototype, "animate"));
  const { answer, requests, connect } = await startBeforeSignIn(
    stack,
    () => new Response(null, { status: 503 }),
  );
  const list = page.getByRole("navigation", { name: "Threads" });
  const saved = list.getByRole("button", { name: /^Thread saved/ }).first();
  await expect.element(saved).toBeVisible();
  // The rows are there with the first picture, so none slides in as a new one.
  expect(slide).not.toHaveBeenCalled();
  // Saved threads are there, and which projects there are is not known yet.
  await expect.element(page.getByText(/Add a project/)).not.toBeInTheDocument();

  await saved.click();
  await expect.element(page.getByText("saved: question 0")).toBeVisible();
  await page.getByRole("textbox", { name: "Message Thread saved" }).click();
  await userEvent.keyboard("Typed early{Enter}");
  await expect.element(page.getByRole("button", { name: "Signing in" })).toBeDisabled();
  // Neither does a computer that the user adds now hear from the page yet.
  const adding = runAtomCommand(appAtomRegistry, connectPairing, {
    host: "http://laptop.test",
    pairingCode: "code",
  });
  // Nothing but the sign-in has left the page.
  expect(new Set(requests)).toEqual(new Set(["/api/auth/session"]));
  expect(connect).not.toHaveBeenCalled();

  const top = saved.element().getBoundingClientRect().top;
  answer("confirmed");
  await adding;
  expect(requests.some((request) => request.startsWith("http://laptop.test/"))).toBe(true);
  const send = page.getByRole("button", { name: "Submit message" });
  await expect.element(send).toBeEnabled();
  // The page the user chose meanwhile stays, with the text, and nothing was sent by itself.
  await expect.element(page.getByText("saved: question 0")).toBeVisible();
  await expect.element(page.getByText("Typed early")).toBeVisible();
  expect(dispatchedCommands().filter(({ type }) => type === "message.dispatch")).toEqual([]);
  expect(saved.element().getBoundingClientRect().top).toBe(top);
  expect(localStorage.getItem(NOTES_KEY)).toContain(HOST);
}

// Live, as the saved list carries the time.
it.live(
  "shows the saved list before the sign-in, and goes on from there once it is confirmed",
  () =>
    Effect.gen(function* () {
      yield* saveList(HOST, ["saved", "second"]);
      yield* Effect.acquireDisposable(
        Effect.sync(() =>
          installFakeEnvironment(["saved", "second"].map((name) => threadWithHistory(name, 1))),
        ),
      );
      yield* Effect.promise(readsBeforeTheSignIn);
    }).pipe(Effect.provide(ConnectionStorage.layer)),
);
