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

import "~/components/ChatView";
import "~/index.css";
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

const refuses = refuseWsl("invalid_credential");
let takes = true;
const wsl = (url: URL) =>
  takes && url.pathname === "/oauth/token"
    ? Response.json({
        access_token: "access",
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        token_type: "Bearer",
        expires_in: 86_400,
        scope: "orchestration:read",
      })
    : refuses(url);

async function keepsWslWhileItWorks() {
  await using stack = new AsyncDisposableStack();
  desktop.machines = [ownMachine, wslMachine];
  localStorage.setItem(NOTES_KEY, JSON.stringify([HOST, WSL]));
  const { answer, requests } = await startBeforeSignIn(stack, wsl);
  const exchanges = () => requests.filter((path) => path.endsWith("/oauth/token")).length;
  answer("confirmed");
  const live = () => {
    const state = appAtomRegistry.get(environmentCatalog.stateAtom(WSL));
    return state._tag === "Success" ? state.value.phase : null;
  };
  await expect.poll(live, { timeout: 5_000 }).toBe("connected");
  expect(exchanges()).toBe(1);

  // The app's token has changed and WSL does not take the new one, while the old sign-in still works.
  takes = false;
  let asked = 0;
  Object.defineProperty(desktop, "machines", {
    get: () => {
      asked += 1;
      return [ownMachine, { ...wslMachine, bootstrapToken: "renewed" }];
    },
  });
  await expect.poll(exchanges, { timeout: 5_000 }).toBe(2);
  // The page asks for its machines again only once it is done with that answer.
  const before = asked;
  await expect.poll(() => asked, { timeout: 5_000 }).toBeGreaterThan(before);
  expect(live()).toBe("connected");
  expect(JSON.parse(localStorage.getItem(NOTES_KEY) ?? "[]")).toContain(WSL);
}

// Live, as the saved list carries the time.
it.live("keeps the note of WSL while its earlier sign-in still works", () =>
  Effect.gen(function* () {
    yield* saveList(HOST, ["saved"]);
    yield* saveList(WSL, ["far"]);
    yield* Effect.acquireDisposable(
      Effect.sync(() => installFakeEnvironment([threadWithHistory("saved", 1)])),
    );
    yield* Effect.promise(keepsWslWhileItWorks);
  }).pipe(Effect.provide(ConnectionStorage.layer)),
);
