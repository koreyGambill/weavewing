import { Persistence } from "@weave/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { clearComposerDraftsEnvironment } from "../composerDraftStore";

export const layerEnvironmentOwnedDataCleanup = Layer.succeed(
  Persistence.EnvironmentOwnedDataCleanup,
  Persistence.EnvironmentOwnedDataCleanup.of({
    clear: Effect.fn("Persistence.EnvironmentOwnedDataCleanup.clear")(
      function* (environmentId, kept) {
        const left: Array<Persistence.UndeletedEnvironmentData> = [];
        // Each step settles on its own, so one failure leaves nothing else behind.
        const step = (data: Persistence.UndeletedEnvironmentData, run: () => Promise<void>) =>
          Effect.promise(run).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not clear data this device keeps of an environment.", {
                environmentId,
                data,
                cause,
              }).pipe(Effect.andThen(Effect.sync(() => void left.push(data)))),
            ),
          );
        // Loaded on use: these stores read connections, which this module sets up.
        if (!kept?.unsent)
          yield* step("unsent drafts", async () => clearComposerDraftsEnvironment(environmentId));
        yield* step("what you opened there", async () =>
          (await import("../environments/forgetEnvironment")).forgetEnvironmentUse(environmentId, {
            removed: kept === undefined,
          }),
        );
        if (!kept?.browserSignIns)
          yield* step("sign-ins in the built-in browser", async () =>
            (
              await import("../environments/forgetEnvironmentBrowserData")
            ).forgetEnvironmentBrowserData(environmentId),
          );
        return left;
      },
    ),
  }),
);
