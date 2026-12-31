import { HOST, NOTES_KEY } from "../../test/earlyStartDesktop";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import * as ConnectionStorage from "~/connection/storage";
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

async function losesTheListOnARefusal() {
  await using stack = new AsyncDisposableStack();
  const { answer, requests, connect } = await startBeforeSignIn(stack);
  const saved = page
    .getByRole("navigation", { name: "Threads" })
    .getByRole("button", { name: /^Thread saved/ })
    .first();
  await expect.element(saved).toBeVisible();
  // Closing the app now would change nothing: the note is still that of the last confirmed start.
  expect(localStorage.getItem(NOTES_KEY)).toContain(HOST);

  await saved.click();
  await page.getByTestId("composer-editor").click();
  await userEvent.keyboard("Typed early{Enter}");
  await expect.element(page.getByText("Typed early").first()).toBeVisible();

  // Whatever the page shows from here on, the note was gone before it.
  const noteWhenGone = new Promise<string | null>((resolve) => {
    const observer = new MutationObserver(() => {
      if (document.querySelector('[aria-label="Threads"]') !== null) return;
      observer.disconnect();
      resolve(localStorage.getItem(NOTES_KEY));
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  answer("refused");
  await expect.element(page.getByRole("heading", { name: /pair/i })).toBeVisible();
  await expect.element(saved).not.toBeInTheDocument();
  expect(await noteWhenGone).toBeNull();
  await expect.element(page.getByText("Typed early")).not.toBeInTheDocument();
  expect(dispatchedCommands()).toEqual([]);
  // The pairing page asks for the computer's name, as it always does.
  expect(new Set(requests)).toEqual(
    new Set(["/api/auth/session", "/api/auth/browser-session", "/.well-known/weave/environment"]),
  );
  expect(connect).not.toHaveBeenCalled();
}

// Live, as the saved list carries the time.
it.live("takes the saved list away at a refusal, and keeps no note for the next start", () =>
  Effect.gen(function* () {
    yield* saveList(HOST, ["saved", "second"]);
    yield* Effect.acquireDisposable(
      Effect.sync(() => installFakeEnvironment([threadWithHistory("saved", 1)])),
    );
    yield* Effect.promise(losesTheListOnARefusal);
  }).pipe(Effect.provide(ConnectionStorage.layer)),
);
