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
  clearOutbox:
    vi.fn<(environmentId: string) => Promise<{ messagesLeft: boolean; filesLeft: string[] }>>(),
  clearDrafts: vi.fn<(environmentId: string) => Promise<string[]>>(),
  settleFiles: vi.fn<(environmentId: string, files: ReadonlyArray<string>) => Promise<void>>(),
  savePreferences: vi.fn<() => Promise<void>>(),
  clearReviews: vi.fn<(environmentId: string) => Promise<void>>(),
  clearComposerErrors: vi.fn(),
  updatePreferences: vi.fn<(update: PreferencesUpdate) => void>(),
}));

vi.mock("../state/thread-outbox-removal", () => ({
  clearThreadOutboxEnvironment: harness.clearOutbox,
}));
vi.mock("../state/use-composer-drafts", () => ({
  clearComposerDraftsEnvironment: harness.clearDrafts,
}));
vi.mock("../features/pull-requests/usePullRequestReviewDraft", () => ({
  clearPullRequestReviewDrafts: harness.clearReviews,
}));
vi.mock("../state/undeleted-attachment-files", () => ({
  settleAttachmentFiles: harness.settleFiles,
}));
vi.mock("../persistence/imperative", () => ({ updatePreferences: harness.savePreferences }));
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

import { cleanPage, feedPageKey, keepCleanPage } from "../features/feed/feedPageCache";
import * as EnvironmentOwnedDataCleanup from "./environment-owned-data-cleanup";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");

describe("EnvironmentOwnedDataCleanup", () => {
  it.effect.each([true, false])(
    "keeps the server's color, and what was not sent only if asked: %s",
    (unsent) =>
      Effect.gen(function* () {
        vi.resetAllMocks();
        harness.clearOutbox.mockResolvedValue({ messagesLeft: false, filesLeft: [] });
        harness.clearDrafts.mockResolvedValue([]);
        harness.settleFiles.mockResolvedValue();
        harness.savePreferences.mockResolvedValue();
        harness.clearReviews.mockResolvedValue();
        const cleanup = yield* Persistence.EnvironmentOwnedDataCleanup;
        expect(yield* cleanup.clear(ENVIRONMENT_ID, { unsent, browserSignIns: true })).toEqual([]);

        expect(harness.clearOutbox).toHaveBeenCalledTimes(unsent ? 0 : 1);
        expect(harness.clearDrafts).toHaveBeenCalledTimes(unsent ? 0 : 1);
        expect(harness.clearReviews).toHaveBeenCalledTimes(unsent ? 0 : 1);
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

  it.effect.each([undefined, { unsent: true, browserSignIns: true }])(
    "drops the cleaned pages of a removed computer, or of one whose data is deleted: %s",
    (kept) =>
      Effect.gen(function* () {
        vi.resetAllMocks();
        harness.clearOutbox.mockResolvedValue({ messagesLeft: false, filesLeft: [] });
        harness.clearDrafts.mockResolvedValue([]);
        // Another computer, whose ID starts the same.
        const other = EnvironmentId.make(`${ENVIRONMENT_ID}0`);
        const keys = [ENVIRONMENT_ID, other].map((id) => feedPageKey(id, "page"));
        for (const key of keys) keepCleanPage(key, { html: "<p>x</p>", links: false });
        const cleanup = yield* Persistence.EnvironmentOwnedDataCleanup;
        yield* cleanup.clear(ENVIRONMENT_ID, kept);
        expect(keys.map((key) => cleanPage(key)?.html)).toEqual([undefined, "<p>x</p>"]);
        vi.resetAllMocks();
      }).pipe(Effect.provide(EnvironmentOwnedDataCleanup.layer)),
  );

  it.effect("tells about messages, files and settings that are still on the phone", () =>
    Effect.gen(function* () {
      vi.resetAllMocks();
      harness.clearOutbox.mockResolvedValue({ messagesLeft: true, filesLeft: ["one"] });
      harness.clearDrafts.mockResolvedValue(["two"]);
      harness.clearReviews.mockResolvedValue();
      harness.settleFiles.mockRejectedValue(new Error("Still there."));
      harness.savePreferences.mockRejectedValue(new Error("Disk is full."));
      const cleanup = yield* Persistence.EnvironmentOwnedDataCleanup;
      expect(yield* cleanup.clear(ENVIRONMENT_ID)).toEqual([
        "queued messages",
        "attachment files",
        "saved settings",
      ]);
      const [environmentId, files] = harness.settleFiles.mock.calls[0]!;
      expect([environmentId, [...files].sort()]).toEqual([ENVIRONMENT_ID, ["one", "two"]]);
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
          return [];
        }),
      );

      harness.clearReviews.mockRejectedValue(new Error("Could not restore review drafts."));
      harness.settleFiles.mockResolvedValue();
      harness.savePreferences.mockResolvedValue();

      const cleanup = yield* Persistence.EnvironmentOwnedDataCleanup;
      expect([...(yield* cleanup.clear(ENVIRONMENT_ID))].sort()).toEqual([
        "queued messages",
        "review comments",
      ]);

      expect(draftsCleared).toBe(true);
      const { transform } = harness.updatePreferences.mock.calls[0]![0];
      expect(transform({ environmentAccents: { [ENVIRONMENT_ID]: "blue" } })).toEqual({
        environmentAccents: {},
      });
      expect(warnings).toHaveLength(2);
      expect(warnings).toContainEqual([
        "Could not clear mobile environment-owned data.",
        {
          environmentId: ENVIRONMENT_ID,
          data: "queued messages",
          errorType: "error",
          errorName: "Error",
          stack: expect.any(String),
        },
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
