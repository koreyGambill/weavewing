import { Persistence } from "@weave/client-runtime/platform";
import { EnvironmentId } from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

const forget = vi.hoisted(() => ({
  drafts: vi.fn<() => void>(),
  use: vi.fn<(environmentId: string, options: { readonly removed: boolean }) => void>(),
  signIns: vi.fn<() => Promise<void>>(),
}));
vi.mock("../composerDraftStore", () => ({ clearComposerDraftsEnvironment: forget.drafts }));
vi.mock("../environments/forgetEnvironment", () => ({ forgetEnvironmentUse: forget.use }));
vi.mock("../environments/forgetEnvironmentBrowserData", () => ({
  forgetEnvironmentBrowserData: forget.signIns,
}));

import { layerEnvironmentOwnedDataCleanup } from "./environmentOwnedDataCleanup";

const office = EnvironmentId.make("office");

it.effect("names what it could not delete, and still deletes the rest", () =>
  Effect.gen(function* () {
    vi.resetAllMocks();
    const cleanup = yield* Persistence.EnvironmentOwnedDataCleanup;
    expect(yield* cleanup.clear(office)).toEqual([]);

    forget.drafts.mockImplementation(() => {
      throw new Error("Storage is full.");
    });
    forget.signIns.mockRejectedValue(new Error("The browser did not answer."));
    expect(yield* cleanup.clear(office)).toEqual([
      "unsent drafts",
      "sign-ins in the built-in browser",
    ]);
    expect(forget.use).toHaveBeenCalledTimes(2);
    expect(forget.use).toHaveBeenLastCalledWith(office, { removed: true });

    expect(yield* cleanup.clear(office, { unsent: true, browserSignIns: true })).toEqual([]);
    expect(forget.drafts).toHaveBeenCalledTimes(2);
    expect(forget.signIns).toHaveBeenCalledTimes(2);
    expect(forget.use).toHaveBeenLastCalledWith(office, { removed: false });
  }).pipe(Effect.provide(layerEnvironmentOwnedDataCleanup)),
);
