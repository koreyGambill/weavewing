import { safeErrorLogAttributes } from "@weave/client-runtime/errors";
import { Persistence } from "@weave/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { clearFeedPagesForEnvironment } from "../features/feed/feedPageCache";
import { clearPullRequestReviewDrafts } from "../features/pull-requests/usePullRequestReviewDraft";
import { type Preferences, updatePreferences } from "../persistence/imperative";
import { appAtomRegistry } from "../state/atom-registry";
import { preferencesWithoutEnvironment } from "../state/forget-environment-preferences";
import { updateMobilePreferencesAtom } from "../state/preferences";
import { clearThreadComposerErrorsForEnvironment } from "../state/thread-composer-error";
import { clearThreadOutboxEnvironment } from "../state/thread-outbox-removal";
import { settleAttachmentFiles } from "../state/undeleted-attachment-files";
import { clearComposerDraftsEnvironment } from "../state/use-composer-drafts";

class EnvironmentOwnedDataClearError extends Schema.TaggedError<EnvironmentOwnedDataClearError>()(
  "EnvironmentOwnedDataClearError",
  { cause: Schema.Defect() },
) {}

export const layer = Layer.succeed(
  Persistence.EnvironmentOwnedDataCleanup,
  Persistence.EnvironmentOwnedDataCleanup.of({
    clear: Effect.fn("Persistence.EnvironmentOwnedDataCleanup.clear")(
      function* (environmentId, kept) {
        const left: Array<Persistence.UndeletedEnvironmentData> = [];
        // Each clear settles on its own: a failure must not interrupt a clear that is still running.
        const settle = (data: Persistence.UndeletedEnvironmentData, clear: () => Promise<void>) =>
          Effect.tryPromise({
            try: clear,
            catch: (cause) => new EnvironmentOwnedDataClearError({ cause }),
          }).pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not clear mobile environment-owned data.", {
                environmentId,
                data,
                ...safeErrorLogAttributes(error.cause),
              }).pipe(Effect.andThen(Effect.sync(() => void left.push(data)))),
            ),
          );
        const filesLeft: Array<string> = [];
        if (!kept?.unsent)
          yield* Effect.all(
            [
              settle("queued messages", async () => {
                const outbox = await clearThreadOutboxEnvironment(environmentId);
                filesLeft.push(...outbox.filesLeft);
                if (outbox.messagesLeft) throw new Error("Some queued messages are still stored.");
              }),
              settle("unsent drafts", async () => {
                filesLeft.push(...(await clearComposerDraftsEnvironment(environmentId)));
              }),
              settle("review comments", () => clearPullRequestReviewDrafts(environmentId)),
            ],
            { concurrency: "unbounded", discard: true },
          );
        yield* settle("attachment files", () => settleAttachmentFiles(environmentId, filesLeft));
        yield* settle("saved settings", async () => {
          clearThreadComposerErrorsForEnvironment(environmentId);
          clearFeedPagesForEnvironment(environmentId);
          const transform = (preferences: Preferences) => {
            const { environmentAccents, ...others } = preferencesWithoutEnvironment(
              preferences,
              environmentId,
            );
            // Its color belongs to the entry in the list, which goes only on removal.
            return kept || environmentAccents === undefined
              ? others
              : { ...others, environmentAccents };
          };
          appAtomRegistry.set(updateMobilePreferencesAtom, { transform });
          // The atom updates the screens and only logs a failure, so this write says if it is saved.
          await updatePreferences(transform);
        });
        return left;
      },
    ),
  }),
);
