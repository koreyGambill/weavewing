import { HOST } from "../../test/earlyStartDesktop";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { Persistence } from "@weave/client-runtime/platform";
import { ThreadId } from "@weave/contracts";
import { compileResolvedKeybindingsConfig } from "@weave/shared/keybindings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { useComposerDraftStore } from "~/composerDraftStore";
import * as ConnectionStorage from "~/connection/storage";
import { saveList, startBeforeSignIn } from "../../test/earlyStart";
import {
  dispatchedCommands,
  installFakeEnvironment,
  serverConfig,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";

import { act } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const typed = () =>
  useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(HOST, ThreadId.make("saved")))
    ?.prompt ?? "";

async function keepsWhatIsTypedFromTheFirstClick() {
  await using stack = new AsyncDisposableStack();
  const drafts = useComposerDraftStore.getState();
  stack.defer(() => void useComposerDraftStore.setState(drafts, true));
  const { answer, connect, router } = await startBeforeSignIn(stack);
  const saved = page
    .getByRole("navigation", { name: "Threads" })
    .getByRole("button", { name: /^Thread saved/ })
    .first();
  await expect.element(saved).toBeVisible();
  // The user's own shortcut, which this device saved at the last start.
  const list = () => document.querySelector('[data-slot="sidebar-wrapper"]');
  const shown = list()?.getAttribute("data-sidebar-state");
  await userEvent.keyboard("{Control>}{Alt>}y{/Alt}{/Control}");
  await vi.waitFor(() => expect(list()?.getAttribute("data-sidebar-state")).not.toBe(shown));
  await userEvent.keyboard("{Control>}{Alt>}y{/Alt}{/Control}");
  await vi.waitFor(() => expect(list()?.getAttribute("data-sidebar-state")).toBe(shown));

  const row = saved.element() as HTMLElement;
  row.focus();
  const press = (key: string) =>
    row.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, composed: true }),
    );
  // Left again for the start page, which has no conversation: these letters are gone.
  await act(async () => {
    row.click();
    press("x");
    await router.navigate({ to: "/" });
  });

  // Within the task of the click: no conversation has been on the page yet.
  await act(() => {
    row.click();
    ["H", "e", "l", "Enter"].forEach(press);
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Hel");
  await expect.element(editor).toHaveFocus();
  await userEvent.keyboard("lo{Enter}");
  await vi.waitFor(() => expect(typed()).toBe("Hello"));
  expect(dispatchedCommands()).toEqual([]);

  answer("confirmed");
  await expect.poll(() => connect.mock.calls.length, { timeout: 5_000 }).toBeGreaterThan(0);
  await expect.element(page.getByRole("button", { name: "Signing in" })).not.toBeInTheDocument();
  await userEvent.keyboard("!");
  await vi.waitFor(() => expect(typed()).toBe("Hello!"));
  await expect.element(editor).toHaveTextContent("Hello!");
  expect(dispatchedCommands().filter(({ type }) => type.startsWith("message."))).toEqual([]);
}

// Live, as the saved list carries the time.
it.live("keeps what is typed after a click in the early list, once and in order", () =>
  Effect.gen(function* () {
    yield* saveList(HOST, ["saved", "second"]);
    const cache = yield* Persistence.EnvironmentCacheStore;
    yield* cache.saveServerConfig(HOST, {
      ...serverConfig(),
      keybindings: compileResolvedKeybindingsConfig([
        { key: "ctrl+alt+y", command: "sidebar.toggle" },
      ]),
    });
    yield* Effect.acquireDisposable(
      Effect.sync(() => installFakeEnvironment([threadWithHistory("saved", 1)])),
    );
    yield* Effect.promise(keepsWhatIsTypedFromTheFirstClick);
  }).pipe(Effect.provide(ConnectionStorage.layer)),
);
