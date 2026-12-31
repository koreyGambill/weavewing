import {
  desktop,
  HOST,
  NOTES_KEY,
  ownMachine,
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
import { ConnectionTransientError } from "@weave/client-runtime/connection";
import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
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

const gone = () => new Response(null, { status: 503 });
const phase = () => {
  const state = appAtomRegistry.get(environmentCatalog.stateAtom(HOST));
  return state._tag === "Success" ? state.value.phase : null;
};

async function keepsEveryRowThroughARestart() {
  await using stack = new AsyncDisposableStack();
  desktop.machines = [ownMachine, wslMachine];
  localStorage.setItem(NOTES_KEY, JSON.stringify([HOST, WSL]));
  // The server has taken the sign-in and restarts: it describes itself late, and drops connections.
  let down = 2;
  const { answer, connect } = await startBeforeSignIn(stack, gone, () =>
    down > 0 && down-- > 0 ? gone() : null,
  );
  connect.mockReturnValueOnce(
    Effect.fail(new ConnectionTransientError({ reason: "transport", detail: "Restarting." })),
  );
  const list = page.getByRole("navigation", { name: "Threads" });
  const rows = () =>
    ["saved", "far"].filter((name) =>
      [...document.querySelectorAll('[aria-label="Threads"] li[data-thread-item]')].some((row) =>
        row.textContent?.includes(`Thread ${name}`),
      ),
    );
  await expect.element(list.getByRole("button", { name: /^Thread saved/ }).first()).toBeVisible();
  await expect.element(list.getByRole("button", { name: /^Thread far/ }).first()).toBeVisible();
  const missing = new Set<string>();
  const watch = new MutationObserver(() => {
    if (rows().length < 2) missing.add(rows().join());
  });
  watch.observe(document.body, { childList: true, subtree: true });
  stack.defer(() => watch.disconnect());

  answer("confirmed");
  await expect.poll(phase, { timeout: 11_000 }).toBe("connected");
  expect(down).toBe(0);
  expect(connect.mock.calls.length).toBeGreaterThan(1);
  expect(rows()).toEqual(["saved", "far"]);
  expect([...missing]).toEqual([]);
  expect(localStorage.getItem(NOTES_KEY)).toBe(JSON.stringify([HOST, WSL]));
}

// Live, as the saved list carries the time.
it.live("keeps every row, and connects, when the servers restart during the start", () =>
  Effect.gen(function* () {
    yield* saveList(HOST, ["saved"]);
    yield* saveList(WSL, ["far"]);
    yield* Effect.acquireDisposable(
      Effect.sync(() => installFakeEnvironment([threadWithHistory("saved", 1)])),
    );
    yield* Effect.promise(keepsEveryRowThroughARestart);
  }).pipe(Effect.provide(ConnectionStorage.layer)),
);
