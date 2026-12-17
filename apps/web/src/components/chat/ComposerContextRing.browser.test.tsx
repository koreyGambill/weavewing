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

import { render } from "../../../test/render";
import { QuickLookStack } from "../../../test/quickLookOutlet";
import { ComposerContextRing } from "./ComposerContextRing";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";

const legacy = vi.hoisted(() => ({ reject: false }));
const mocks = vi.hoisted(() => ({
  persist: vi.fn(async () =>
    legacy.reject
      ? AsyncResult.failure<typeof DEFAULT_SERVER_SETTINGS>(
          Cause.die(new Error("Unknown provider mutation: setCompaction")),
        )
      : AsyncResult.success(DEFAULT_SERVER_SETTINGS),
  ),
  preview: vi.fn(async () => AsyncResult.success({ count: 2, fingerprint: "preview-fingerprint" })),
  canWrite: false,
  canOperate: false,
  persistThread: vi.fn(async (): Promise<AsyncResult.AsyncResult<{ sequence: number }>> =>
    AsyncResult.success({ sequence: 1 }),
  ),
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
vi.mock(import("../../state/use-atom-command"), async () => {
  const { serverEnvironment } = await import("../../state/server");
  return {
    useAtomCommand: (command) =>
      (command.label === serverEnvironment.previewCompactionReplacement.label
        ? mocks.preview
        : mocks.persistThread) as never,
  };
});
const tools = vi.hoisted(() => ({ available: false }));
vi.mock(import("./ComposerToolsControl"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useThreadToolsSource: (() => (tools.available ? {} : null)) as never,
    ThreadToolsPanel: ({ onApplied }: { onApplied?: () => void }) => (
      <button type="button" onClick={onApplied}>
        Tools panel
      </button>
    ),
  };
});
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  usePersistEnvironmentProviderInstanceMutation: () => mocks.persist,
}));

it("guards the connection setting separately from Compact and resets only the override", async () => {
  mocks.persist.mockClear();
  mocks.persistThread.mockClear();
  mocks.preview.mockClear();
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
  const popup = (
    target = instanceId,
    compactionOverrides = remembered,
    threadId = scope.threadId,
    running = false,
  ) => (
    <QuickLookStack threadRef={{ ...scope, threadId }}>
      <ComposerContextRing
        threadRef={{ ...scope, threadId }}
        usage={usage}
        running={running}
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
    </QuickLookStack>
  );
  const container = document.createElement("div");
  container.className = "fixed bottom-8 right-8";
  await using screen = await render(popup(), { container });
  await userEvent.click(page.getByRole("button", { name: /^Context:/ }));
  const overview = page.getByRole("tab", { name: "Overview" });
  const latest = page.getByRole("tab", { name: "Latest" });
  await expect.element(overview).toHaveAttribute("aria-selected", "true");
  await expect
    .element(page.getByRole("tabpanel", { name: "Overview" }).getByRole("button"))
    .not.toBeInTheDocument();
  (overview.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(latest).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(latest).toHaveAttribute("aria-selected", "true");
  await screen.rerender(popup(instanceId, remembered, scope.threadId, true));
  await expect
    .element(page.getByRole("tab", { name: "Current" }))
    .toHaveAttribute("aria-selected", "true");
  await screen.rerender(popup());
  await userEvent.click(page.getByRole("tab", { name: "Compaction" }));

  await userEvent.click(page.getByRole("combobox", { name: "Apply compaction setting to" }));
  await userEvent.click(page.getByRole("option", { name: "Connection default", exact: true }));
  const reset = page.getByRole("button", { name: "Reset default" });
  await expect.element(reset).toBeDisabled();
  await expect
    .element(page.getByRole("button", { name: "Apply to all threads…" }))
    .not.toBeInTheDocument();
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
    expectedGeneration: null,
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
    expectedGeneration: null,
  });
  legacy.reject = false;
  await userEvent.click(page.getByRole("button", { name: "Apply to all threads…" }));
  await expect
    .element(
      page.getByText(
        /Set the connection default to 120,000 tokens \(new context only\) and clear 2 thread overrides/,
      ),
    )
    .toBeVisible();
  expect(mocks.persist).toHaveBeenCalledTimes(2);
  const confirm = page.getByRole("button", { name: "Confirm apply to all threads" });
  mocks.persist.mockResolvedValueOnce(
    AsyncResult.failure<typeof DEFAULT_SERVER_SETTINGS>(
      Cause.die(new Error("Compaction settings changed.")),
    ),
  );
  await userEvent.click(confirm);
  expect(mocks.persist).toHaveBeenCalledTimes(3);
  await expect
    .element(page.getByText("Couldn’t apply to all threads. Review the affected threads again."))
    .toBeVisible();
  await expect.element(confirm).not.toBeInTheDocument();
  mocks.preview.mockResolvedValueOnce(
    AsyncResult.success({ count: 0, fingerprint: "fresh-preview" }),
  );
  await userEvent.click(page.getByRole("button", { name: "Apply to all threads…" }));
  await expect.element(page.getByText(/clear 0 thread overrides/)).toBeVisible();
  await userEvent.click(confirm);
  expect(mocks.preview).toHaveBeenCalledTimes(2);
  expect(mocks.persist).toHaveBeenLastCalledWith({
    operation: "replaceCompaction",
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    value: { driver: "codex", limit: 120_000, scope: "body_after_prefix" },
    fingerprint: "fresh-preview",
  });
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
  const limitInput = page.getByRole("textbox", { name: "Limit (tokens)" });
  await userEvent.fill(limitInput, "110000");
  await screen.rerender(popup(instanceId, remembered, ThreadId.make("another-compaction-thread")));
  await expect.element(limitInput).not.toBeInTheDocument();
  await screen.rerender(popup());
  await userEvent.click(page.getByRole("button", { name: /^Context:/ }));
  await userEvent.click(page.getByRole("tab", { name: "Compaction" }));
  await expect.element(limitInput).toHaveValue("90000");
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _restoreViewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(540, 420);
  await userEvent.click(page.getByRole("textbox", { name: "Limit (tokens)" }));
  await userEvent.tab();
  await expect.element(page.getByRole("combobox", { name: "Tokens counted" })).toHaveFocus();
  await userEvent.tab();
  const resetThread = page.getByRole("button", { name: "Reset thread override" });
  await expect.element(resetThread).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(mocks.persistThread).toHaveBeenCalledExactlyOnceWith({
    environmentId: scope.environmentId,
    input: {
      threadId: scope.threadId,
      compactionOverride: {
        instanceId,
        value: null,
        expectedGeneration: null,
        expectedRevision: null,
      },
    },
  });
  mocks.persistThread.mockResolvedValueOnce(
    AsyncResult.failure<{ sequence: number }>(
      Cause.die(new Error("Unknown RPC thread.setCompactionOverride")),
    ),
  );
  await userEvent.click(resetThread);
  await expect.element(page.getByText(/check the server version/)).toBeVisible();
  expect(onCompact).not.toHaveBeenCalled();
});

it("closes the quick look when starting compaction", async () => {
  const threadRef = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("compact-now"),
  };
  const onCompact = vi.fn();
  await using _screen = await render(
    <QuickLookStack threadRef={threadRef}>
      <ComposerContextRing
        threadRef={threadRef}
        usage={deriveLatestContextWindowSnapshot([], {
          usedTokens: 35_000,
          inputTokens: 23_000,
          cachedInputTokens: 9_000,
          outputTokens: 12_000,
          maxTokens: 200_000,
          updatedAt: "2026-12-12T19:00:00.000Z",
        })}
        cost={null}
        providerInstanceId={ProviderInstanceId.make("codex")}
        settings={DEFAULT_UNIFIED_SETTINGS}
        compactDisabledReason={null}
        onCompact={onCompact}
      />
    </QuickLookStack>,
  );
  (page.getByRole("button", { name: /^Context:/ }).element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  (page.getByRole("tab", { name: "Compaction" }).element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  (page.getByRole("button", { name: "Compact", exact: true }).element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  expect(onCompact).toHaveBeenCalledOnce();
  await expect
    .element(page.getByRole("region", { name: "Context inspector" }))
    .not.toBeInTheDocument();
});

it("opens Tools in Context's Tools tab, staying open there, and leaves for the thread brief, closing the quick look", async () => {
  tools.available = true;
  await using _restoreTools = { [Symbol.asyncDispose]: async () => void (tools.available = false) };
  const threadRef = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("brief-thread"),
  };
  using show = vi
    .spyOn(useThreadContextSidebarStore.getState(), "show")
    .mockImplementation(() => {});
  await using _screen = await render(
    <QuickLookStack threadRef={threadRef}>
      <ComposerContextRing
        threadRef={threadRef}
        usage={null}
        cost={null}
        providerInstanceId={null}
        settings={DEFAULT_UNIFIED_SETTINGS}
        compactDisabledReason={null}
        onCompact={vi.fn()}
      />
    </QuickLookStack>,
  );
  const ring = page.getByRole("button", { name: "Context: no usage reported yet" });
  const quickLook = page.getByRole("region", { name: "Context inspector" });
  await userEvent.click(ring);
  await expect.element(quickLook.getByRole("button", { name: "Open in panel" })).toBeVisible();

  await userEvent.click(page.getByRole("tab", { name: "Tools" }));
  await expect.element(page.getByText("Tools panel")).toBeVisible();
  await userEvent.click(quickLook.getByRole("button", { name: "Open in panel" }));
  expect(show).toHaveBeenCalledExactlyOnceWith("details", {
    thread: threadRef,
    section: "details:tools",
  });
  await expect
    .element(quickLook.getByRole("tab", { name: "Tools" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(page.getByText("Tools panel")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(quickLook).not.toBeInTheDocument();
  show.mockClear();

  await userEvent.click(ring);
  await userEvent.click(page.getByRole("tab", { name: "Tools" }));
  await userEvent.click(page.getByRole("button", { name: "Tools panel" }));
  await expect.element(quickLook).not.toBeInTheDocument();

  await userEvent.click(ring);
  await userEvent.click(page.getByRole("tab", { name: "Handoff" }));
  await userEvent.click(page.getByRole("button", { name: "Open thread brief" }));
  expect(show).toHaveBeenCalledExactlyOnceWith("details", {
    thread: threadRef,
    section: "details:brief",
  });
  await expect.element(quickLook).not.toBeInTheDocument();
});
