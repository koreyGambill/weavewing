import { assert, it } from "@effect/vitest";
import { ContextHandoffId, ProviderDriverKind } from "@t3tools/contracts";

import { shouldPrepareLegacyImportHandoff } from "./Orchestrator.ts";

const importedSession = (driver: string) => ({
  driver: ProviderDriverKind.make(driver),
  nativeThreadRef: {
    driver: ProviderDriverKind.make(driver),
    nativeId: "0b9c2f4e-1d6a-4c1e-9a55-2f0d7c3b8e11",
    strength: "strong" as const,
  },
  handoffIds: [],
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
      activeProviderThread: importedSession("acpRegistry"),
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

it("leaves imported text out of a turn that resumes an imported Claude or Codex session", () => {
  for (const driver of ["claudeAgent", "codex"]) {
    assert.isFalse(
      shouldPrepareLegacyImportHandoff({
        historyOrigin: "v1_import",
        hasCompletedRun: false,
        legacyImportItemCount: 2,
        activeProviderThread: importedSession(driver),
      }),
    );
  }
});

it("reissues imported context to a session that an earlier delivery started", () => {
  assert.isTrue(
    shouldPrepareLegacyImportHandoff({
      historyOrigin: "v1_import",
      hasCompletedRun: false,
      legacyImportItemCount: 2,
      activeProviderThread: {
        ...importedSession("codex"),
        handoffIds: [ContextHandoffId.make("context-handoff:legacy")],
      },
    }),
  );
});
