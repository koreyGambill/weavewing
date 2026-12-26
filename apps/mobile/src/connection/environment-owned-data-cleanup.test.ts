import { Persistence } from "@weave/client-runtime/platform";
import { EnvironmentId } from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { vi } from "vite-plus/test";

import type { Preferences } from "../persistence/mobile-preferences";

type PreferencesUpdate = {
  readonly transform: (preferences: Preferences) => Partial<Preferences>;
};

const harness = vi.hoisted(() => ({
  clearOutbox: vi.fn<(environmentId: string) => Promise<void>>(),
  clearDrafts: vi.fn<(environmentId: string) => Promise<void>>(),
  clearComposerErrors: vi.fn(),
  updatePreferences: vi.fn<(update: PreferencesUpdate) => void>(),
}));

vi.mock("../state/thread-outbox-removal", () => ({
  clearThreadOutboxEnvironment: harness.clearOutbox,
}));
vi.mock("../state/use-composer-drafts", () => ({
  clearComposerDraftsEnvironment: harness.clearDrafts,
}));
vi.mock("../state/preferences", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    updateMobilePreferencesAtom: Atom.writable(
      () => null,
      (_, update: PreferencesUpdate) => harness.updatePreferences(update),
    ),
  };
});
vi.mock("../state/thread-composer-error", () => ({
  clearThreadComposerErrorsForEnvironment: harness.clearComposerErrors,
}));

import * as EnvironmentOwnedDataCleanup from "./environment-owned-data-cleanup";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");

describe("EnvironmentOwnedDataCleanup", () => {
  it.effect.each([true, false])(
    "keeps the server's color, and what was not sent only if asked: %s",
    (unsent) =>
      Effect.gen(function* () {
        vi.resetAllMocks();
        harness.clearOutbox.mockResolvedValue();
        harness.clearDrafts.mockResolvedValue();
        const cleanup = yield* Persistence.EnvironmentOwnedDataCleanup;
        yield* cleanup.clear(ENVIRONMENT_ID, { unsent, browserSignIns: true });

        expect(harness.clearOutbox).toHaveBeenCalledTimes(unsent ? 0 : 1);
        expect(harness.clearDrafts).toHaveBeenCalledTimes(unsent ? 0 : 1);
        const { transform } = harness.updatePreferences.mock.calls[0]![0];
        expect(
          transform({
            environmentAccents: { [ENVIRONMENT_ID]: "blue" },
            environmentDefaultsApplied: {},
          }),
        ).toEqual({ environmentDefaultsApplied: {} });
        vi.resetAllMocks();
      }).pipe(Effect.provide(EnvironmentOwnedDataCleanup.layer)),
  );

  it.effect("waits for the other clears and logs a bounded warning when one rejects", () => {
    const warnings: Array<unknown> = [];
    let releaseDrafts = () => {};
    let draftsCleared = false;
    // The drafts clear finishes only after the outbox failure is logged.
    const logger = Logger.make(({ message }) => {
      warnings.push(message);
      releaseDrafts();
    });
    return Effect.gen(function* () {
      harness.clearOutbox.mockRejectedValue(new Error("Some queued messages could not be read."));
      harness.clearDrafts.mockImplementation(() =>
        new Promise<void>((resolve) => {
          releaseDrafts = resolve;
        }).then(() => {
          draftsCleared = true;
        }),
      );

      const cleanup = yield* Persistence.EnvironmentOwnedDataCleanup;
      yield* cleanup.clear(ENVIRONMENT_ID);

      expect(draftsCleared).toBe(true);
      const { transform } = harness.updatePreferences.mock.calls[0]![0];
      expect(transform({ environmentAccents: { [ENVIRONMENT_ID]: "blue" } })).toEqual({
        environmentAccents: {},
      });
      expect(warnings).toEqual([
        [
          "Could not clear mobile environment-owned data.",
          {
            environmentId: ENVIRONMENT_ID,
            operation: "outbox",
            errorType: "error",
            errorName: "Error",
            stack: expect.any(String),
          },
        ],
      ]);
    }).pipe(
      Effect.provide(
        Layer.merge(
          EnvironmentOwnedDataCleanup.layer,
          Logger.layer([logger], { mergeWithExisting: false }),
        ),
      ),
    );
  });
});
