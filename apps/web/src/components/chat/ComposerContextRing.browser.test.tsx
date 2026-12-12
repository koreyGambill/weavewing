import "~/index.css";

import {
  AuthSettingsWriteScope,
  EnvironmentId,
  ProviderInstanceId,
  ProviderDriverKind,
  ThreadId,
} from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { DEFAULT_SERVER_SETTINGS, DEFAULT_UNIFIED_SETTINGS } from "@weave/contracts/settings";
import { deriveLatestContextWindowSnapshot } from "@weave/client-runtime/state/context-window";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ComposerContextRing } from "./ComposerContextRing";

const mocks = vi.hoisted(() => ({
  persist: vi.fn(async () => AsyncResult.success(DEFAULT_SERVER_SETTINGS)),
  canWrite: false,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (_environmentId, scope) =>
    scope === AuthSettingsWriteScope && mocks.canWrite,
  readEnvironmentScope: (_environmentId, scope) =>
    scope === AuthSettingsWriteScope && mocks.canWrite,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  usePersistEnvironmentProviderInstanceMutation: () => mocks.persist,
}));

it("guards the connection setting separately from Compact and resets only the override", async () => {
  mocks.persist.mockClear();
  mocks.canWrite = false;
  const scope = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("compaction-thread"),
  };
  const instanceId = ProviderInstanceId.make("codex");
  const usage = deriveLatestContextWindowSnapshot([], {
    usedTokens: 35_000,
    inputTokens: 23_000,
    cachedInputTokens: 9_000,
    outputTokens: 12_000,
    maxTokens: 200_000,
    updatedAt: "2026-12-12T19:00:00.000Z",
    codexCompactionConfig: {
      limit: 120_000,
      scope: "body_after_prefix",
      sessionStartedAt: "2026-12-12T18:00:00.000Z",
      launchOverride: { limit: 120_000, scope: "body_after_prefix" },
    },
  });
  const onCompact = vi.fn();
  const popup = () => (
    <ComposerContextRing
      threadRef={scope}
      usage={usage}
      cost={null}
      providerInstanceId={instanceId}
      settings={{
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            config: {
              launchArgs: "--profile work",
              autoCompaction: { limit: 120_000, scope: "body_after_prefix" },
            },
          },
        },
      }}
      compactDisabledReason="Wait for the current work to finish."
      onCompact={onCompact}
    />
  );
  const container = document.createElement("div");
  container.className = "fixed bottom-8 right-8";
  await using screen = await render(popup(), { container });
  await userEvent.click(page.getByRole("button", { name: /^Context:/ }));
  const reset = page.getByRole("button", { name: "Reset connection override" });
  await expect.element(reset).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Compact", exact: true })).toBeDisabled();
  await expect.element(page.getByText("Wait for the current work to finish.")).toBeVisible();
  await expect.element(page.getByText(/after the carried prefix\.$/)).toBeVisible();
  await expect.element(page.getByText("Free", { exact: true })).not.toBeInTheDocument();

  mocks.canWrite = true;
  await screen.rerender(popup());
  await userEvent.click(reset);
  expect(mocks.persist).toHaveBeenCalledExactlyOnceWith({
    operation: "upsert",
    instanceId,
    instance: {
      driver: ProviderDriverKind.make("codex"),
      config: { launchArgs: "--profile work" },
    },
  });
  expect(onCompact).not.toHaveBeenCalled();
});
