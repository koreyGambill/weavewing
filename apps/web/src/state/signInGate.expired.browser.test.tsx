import { HOST, WSL } from "../../test/earlyStartDesktop";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import "~/components/ChatView";
import "~/index.css";
import * as ConnectionStorage from "~/connection/storage";
import { losesListsToRefusedConnections, saveList } from "../../test/earlyStart";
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

// Live, as the saved list carries the time.
it.live("takes the lists and their notes away when the access has expired", () =>
  Effect.gen(function* () {
    yield* saveList(HOST, ["saved"]);
    yield* saveList(WSL, ["far"]);
    yield* Effect.acquireDisposable(
      Effect.sync(() => installFakeEnvironment([threadWithHistory("saved", 1)])),
    );
    yield* Effect.promise(() =>
      losesListsToRefusedConnections("session-expired", "expired_credential"),
    );
  }).pipe(Effect.provide(ConnectionStorage.layer)),
);
