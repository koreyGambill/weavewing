import { safeErrorLogAttributes } from "@weave/client-runtime/errors";
import { Persistence } from "@weave/client-runtime/platform";
import type { EnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { appAtomRegistry } from "../state/atom-registry";
import { preferencesWithoutEnvironment } from "../state/forget-environment-preferences";
import { updateMobilePreferencesAtom } from "../state/preferences";
import { clearThreadComposerErrorsForEnvironment } from "../state/thread-composer-error";
import { clearThreadOutboxEnvironment } from "../state/thread-outbox-removal";
import { clearComposerDraftsEnvironment } from "../state/use-composer-drafts";

class EnvironmentOwnedDataClearError extends Schema.TaggedError<EnvironmentOwnedDataClearError>()(
  "EnvironmentOwnedDataClearError",
  { cause: Schema.Defect() },
) {}

export const layer = Layer.succeed(
  Persistence.EnvironmentOwnedDataCleanup,
  Persistence.EnvironmentOwnedDataCleanup.of({
    clear: Effect.fn("Persistence.EnvironmentOwnedDataCleanup.clear")(
      function (environmentId, kept) {
        // Each clear settles on its own: a failure must not interrupt a clear that is still running.
        const settle = (
          operation: "outbox" | "drafts",
          clear: (environmentId: EnvironmentId) => Promise<void>,
        ) =>
          Effect.tryPromise({
            try: () => clear(environmentId),
            catch: (cause) => new EnvironmentOwnedDataClearError({ cause }),
          }).pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not clear mobile environment-owned data.", {
                environmentId,
                operation,
                ...safeErrorLogAttributes(error.cause),
              }),
            ),
          );
        return Effect.all(
          [
            ...(kept?.unsent
              ? []
              : [
                  settle("outbox", clearThreadOutboxEnvironment),
                  settle("drafts", clearComposerDraftsEnvironment),
                ]),
            Effect.sync(() => clearThreadComposerErrorsForEnvironment(environmentId)),
            Effect.sync(() =>
              appAtomRegistry.set(updateMobilePreferencesAtom, {
                transform: (preferences) => {
                  const { environmentAccents, ...others } = preferencesWithoutEnvironment(
                    preferences,
                    environmentId,
                  );
                  // Its color belongs to the entry in the list, which goes only on removal.
                  return kept || environmentAccents === undefined
                    ? others
                    : { ...others, environmentAccents };
                },
              }),
            ),
          ],
          { concurrency: "unbounded", discard: true },
        );
      },
    ),
  }),
);
