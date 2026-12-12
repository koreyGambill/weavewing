import "~/index.css";

import {
  AuthProvidersManageScope,
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ProviderInstanceId,
  ProviderDriverKind,
  ThreadId,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { DEFAULT_SERVER_SETTINGS, DEFAULT_UNIFIED_SETTINGS } from "@weave/contracts/settings";
import { deriveLatestContextWindowSnapshot } from "@weave/client-runtime/state/context-window";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { ComposerContextRing } from "./ComposerContextRing";

const legacy = vi.hoisted(() => ({ reject: false }));
const mocks = vi.hoisted(() => ({
  persist: vi.fn(async () =>
    legacy.reject
      ? AsyncResult.failure<typeof DEFAULT_SERVER_SETTINGS>(
          Cause.die(new Error("Unknown provider mutation: setCompaction")),
        )
      : AsyncResult.success(DEFAULT_SERVER_SETTINGS),
  ),
  canWrite: false,
  canOperate: false,
  persistThread: vi.fn(async () => AsyncResult.success({ sequence: 1 })),
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (_environmentId, scope) =>
    scope === AuthProvidersManageScope
      ? mocks.canWrite
      : scope === AuthOrchestrationOperateScope && mocks.canOperate,
  readEnvironmentScope: (_environmentId, scope) =>
    scope === AuthProvidersManageScope
      ? mocks.canWrite
      : scope === AuthOrchestrationOperateScope && mocks.canOperate,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: () => mocks.persistThread as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  usePersistEnvironmentProviderInstanceMutation: () => mocks.persist,
}));

it("guards the connection setting separately from Compact and resets only the override", async () => {
  mocks.persist.mockClear();
  mocks.persistThread.mockClear();
  mocks.canWrite = false;
  mocks.canOperate = false;
  legacy.reject = false;
  const scope = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("compaction-thread"),
  };
  const instanceId = ProviderInstanceId.make("codex");
  const alternateInstanceId = ProviderInstanceId.make("codex_alternate");
  const alternateOverride = {
    driver: "codex",
    limit: 150_000,
    scope: "body_after_prefix",
  } as const;
  const remembered = {
    [instanceId]: { driver: "codex", limit: 90_000, scope: "total" },
    [alternateInstanceId]: alternateOverride,
  } as const;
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
      threadOverride: null,
    },
  });
  const onCompact = vi.fn();
  const popup = (target = instanceId, compactionOverrides = remembered) => (
    <ComposerContextRing
      threadRef={scope}
      usage={usage}
      cost={null}
      providerInstanceId={target}
      reportingInstanceId={instanceId}
      compactionOverrides={compactionOverrides}
      settings={{
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [alternateInstanceId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex alternate",
          },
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
  await userEvent.click(page.getByRole("combobox", { name: "Apply compaction setting to" }));
  await userEvent.click(page.getByRole("option", { name: "Connection default", exact: true }));
  const reset = page.getByRole("button", { name: "Reset default" });
  await expect.element(reset).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Compact", exact: true })).toBeDisabled();
  await expect.element(page.getByText("Wait for the current work to finish.")).toBeVisible();
  await expect.element(page.getByText(/Excludes context carried forward/)).toBeVisible();
  await expect.element(page.getByText("Free", { exact: true })).not.toBeInTheDocument();

  mocks.canWrite = true;
  await screen.rerender(popup());
  await userEvent.click(reset);
  expect(mocks.persist).toHaveBeenCalledExactlyOnceWith({
    operation: "setCompaction",
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    value: null,
  });
  legacy.reject = true;
  await userEvent.click(reset);
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(mocks.persist).toHaveBeenCalledTimes(2);
  expect(mocks.persist).toHaveBeenLastCalledWith({
    operation: "setCompaction",
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    value: null,
  });
  legacy.reject = false;
  mocks.canWrite = false;
  mocks.canOperate = true;
  await screen.rerender(popup());
  await userEvent.click(page.getByRole("combobox", { name: "Apply compaction setting to" }));
  await userEvent.click(page.getByRole("option", { name: "This thread", exact: true }));
  await expect.element(page.getByRole("textbox", { name: "Limit (tokens)" })).toHaveValue("90000");
  await expect
    .element(page.getByText("The saved thread setting is waiting for a safe reload."))
    .toBeVisible();
  await screen.rerender(popup(alternateInstanceId));
  await expect.element(page.getByRole("textbox", { name: "Limit (tokens)" })).toHaveValue("150000");
  await expect.element(page.getByText(/Editing Codex alternate/)).toBeVisible();
  await screen.rerender(popup());
  await expect.element(page.getByRole("textbox", { name: "Limit (tokens)" })).toHaveValue("90000");
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using restoreViewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(540, 420);
  const count = page.getByRole("combobox", { name: "Tokens counted" });
  await act(() => {
    const control = count.element();
    if (control instanceof HTMLElement) control.focus();
  });
  await userEvent.tab();
  const resetThread = page.getByRole("button", { name: "Reset thread override" });
  await expect.element(resetThread).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(mocks.persistThread).toHaveBeenCalledExactlyOnceWith({
    environmentId: scope.environmentId,
    input: { threadId: scope.threadId, compactionOverride: { instanceId, value: null } },
  });
  expect(onCompact).not.toHaveBeenCalled();
});
