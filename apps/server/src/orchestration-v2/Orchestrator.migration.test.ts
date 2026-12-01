import { assert, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts";

import { shouldPrepareLegacyImportHandoff } from "./Orchestrator.ts";

const nativeSession = (driver: string) => ({
  driver: ProviderDriverKind.make(driver),
  nativeThreadRef: {
    driver: ProviderDriverKind.make(driver),
    nativeId: "0b9c2f4e-1d6a-4c1e-9a55-2f0d7c3b8e11",
    strength: "strong" as const,
  },
  nativeMetadata: null,
});

it("reissues imported context until a V2 run completes", () => {
  assert.isTrue(
    shouldPrepareLegacyImportHandoff({
      historyOrigin: "v1_import",
      hasCompletedRun: false,
      legacyImportItemCount: 2,
    }),
  );
  assert.isFalse(
    shouldPrepareLegacyImportHandoff({
      historyOrigin: "v1_import",
      hasCompletedRun: false,
      legacyImportItemCount: 2,
      activeProviderThread: nativeSession("acpRegistry"),
    }),
  );
  assert.isFalse(
    shouldPrepareLegacyImportHandoff({
      historyOrigin: "v1_import",
      hasCompletedRun: true,
      legacyImportItemCount: 2,
    }),
  );
  assert.isFalse(
    shouldPrepareLegacyImportHandoff({
      historyOrigin: undefined,
      hasCompletedRun: false,
      legacyImportItemCount: 2,
    }),
  );
  assert.isFalse(
    shouldPrepareLegacyImportHandoff({
      historyOrigin: "v1_import",
      hasCompletedRun: false,
      legacyImportItemCount: 0,
    }),
  );
});

it("sends imported text to a disk import's session, but not to a carried session", () => {
  for (const driver of ["claudeAgent", "codex"]) {
    assert.isTrue(
      shouldPrepareLegacyImportHandoff({
        historyOrigin: "v1_import",
        hasCompletedRun: false,
        legacyImportItemCount: 2,
        activeProviderThread: nativeSession(driver),
      }),
    );
    assert.isFalse(
      shouldPrepareLegacyImportHandoff({
        historyOrigin: "v1_import",
        hasCompletedRun: false,
        legacyImportItemCount: 2,
        activeProviderThread: {
          ...nativeSession(driver),
          nativeMetadata: { importedHistory: true },
        },
      }),
    );
  }
});
