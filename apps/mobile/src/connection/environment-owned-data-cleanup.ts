import { safeErrorLogAttributes } from "@weave/client-runtime/errors";
import { Persistence } from "@weave/client-runtime/platform";
import type { EnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { clearPullRequestReviewDrafts } from "../features/pull-requests/usePullRequestReviewDraft";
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
          data: Persistence.UndeletedEnvironmentData,
          clear: (environmentId: EnvironmentId) => Promise<void>,
        ) =>
          Effect.tryPromise({
            try: () => clear(environmentId),
            catch: (cause) => new EnvironmentOwnedDataClearError({ cause }),
          }).pipe(
            Effect.as<ReadonlyArray<Persistence.UndeletedEnvironmentData>>([]),
            Effect.catch((error) =>
              Effect.logWarning("Could not clear mobile environment-owned data.", {
                environmentId,
                data,
                ...safeErrorLogAttributes(error.cause),
              }).pipe(Effect.as([data])),
            ),
          );
        return Effect.all(
          [
            ...(kept?.unsent
              ? []
              : [
                  settle("queued messages", clearThreadOutboxEnvironment),
                  settle("unsent drafts", clearComposerDraftsEnvironment),
                  settle("review comments", clearPullRequestReviewDrafts),
                ]),
            Effect.sync(() => {
              clearThreadComposerErrorsForEnvironment(environmentId);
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
              });
              return [];
            }),
          ],
          { concurrency: "unbounded" },
        ).pipe(Effect.map((left) => left.flat()));
      },
    ),
  }),
);
