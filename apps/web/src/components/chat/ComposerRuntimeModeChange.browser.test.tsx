import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, type RuntimeMode, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  applyRuntimeMode: vi.fn<(value: unknown) => Promise<AtomCommandResult<void, unknown>>>(),
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => (value: unknown) => mocks.applyRuntimeMode(value)) as never,
}));

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { ComposerBannerStack } from "./ComposerBannerStack";
import {
  awaitPendingRuntimeModeApply,
  pendingRuntimeModeBannerItem,
  readRuntimeModeChange,
  useApplyThreadRuntimeMode,
} from "./ComposerRuntimeModeChange";

const environmentId = EnvironmentId.make("environment-local");
const threadMode: RuntimeMode = "full-access";

function PendingAccess(props: {
  readonly threadId: string;
  readonly restartsTurn?: boolean;
  readonly threadMode?: RuntimeMode;
}) {
  const target = scopeThreadRef(environmentId, ThreadId.make(props.threadId));
  const { apply, applying } = useApplyThreadRuntimeMode(target);
  const pick = useComposerDraftStore(
    (store) => store.getComposerDraft(target)?.runtimeMode ?? null,
  );
  if (pick === null || pick === (props.threadMode ?? threadMode)) return <p>No pending change</p>;
  return (
    <ComposerBannerStack
      items={[
        pendingRuntimeModeBannerItem({
          runtimeMode: pick,
          restartsTurn: props.restartsTurn ?? false,
          applying,
          onApply: () => void apply(target, pick),
          onDiscard: () => useComposerDraftStore.getState().setRuntimeMode(target, null),
        }),
      ]}
    />
  );
}

function pick(threadId: string) {
  const target = scopeThreadRef(environmentId, ThreadId.make(threadId));
  useComposerDraftStore.getState().setRuntimeMode(target, "approval-required");
  return target;
}

it("shows a pending access level and saves it to the thread on Apply", async () => {
  mocks.applyRuntimeMode.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  const target = pick("thread-apply");
  await using _screen = await render(<PendingAccess threadId="thread-apply" />);

  await expect.element(page.getByText("Access level pending: Supervised")).toBeInTheDocument();
  await page.getByRole("button", { name: "Apply", exact: true }).click();

  await expect.element(page.getByText("No pending change")).toBeInTheDocument();
  expect(mocks.applyRuntimeMode).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId,
      input: expect.objectContaining({
        threadId: target.threadId,
        runtimeMode: "approval-required",
      }),
    }),
  );
});

it("offers to restart a running turn when applying", async () => {
  pick("thread-restart");
  await using _screen = await render(<PendingAccess threadId="thread-restart" restartsTurn />);

  await expect.element(page.getByRole("button", { name: "Apply and restart" })).toBeInTheDocument();
});

it("waits for an in-flight Apply before resolving Send, preserving newer picks and failed Applies", async () => {
  let finish = (_result: AtomCommandResult<void, unknown>) => {};
  mocks.applyRuntimeMode.mockReset().mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const target = pick("thread-in-flight");
  await using _screen = await render(<PendingAccess threadId="thread-in-flight" />);
  expect(readRuntimeModeChange(target, threadMode)).toBe("approval-required");

  // 1. Apply fails: a concurrent Send waits for Apply and still carries the pending pick.
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await vi.waitFor(() => expect(mocks.applyRuntimeMode).toHaveBeenCalledOnce());
  const failedWait = awaitPendingRuntimeModeApply(target);
  finish(AsyncResult.failure(Cause.fail(new Error("offline"))));
  const failedApplied = await failedWait;
  expect(failedApplied).toBeUndefined();
  expect(readRuntimeModeChange(target, failedApplied ?? threadMode)).toBe("approval-required");
  await expect.element(page.getByText("Access level pending: Supervised")).toBeInTheDocument();

  // 2. While Apply for "auto-accept-edits" is in flight, user picks narrower "approval-required":
  // Send waits for Apply to settle, then carries the newer "approval-required" pick.
  useComposerDraftStore.getState().setRuntimeMode(target, "auto-accept-edits");
  mocks.applyRuntimeMode.mockReset().mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await vi.waitFor(() => expect(mocks.applyRuntimeMode).toHaveBeenCalledOnce());
  useComposerDraftStore.getState().setRuntimeMode(target, "approval-required");
  const newerPickWait = awaitPendingRuntimeModeApply(target);
  finish(AsyncResult.success(undefined));
  const applied = await newerPickWait;
  expect(applied).toBe("auto-accept-edits");
  expect(readRuntimeModeChange(target, applied ?? threadMode)).toBe("approval-required");

  // 3. Apply succeeds with no newer pick: Send waits for Apply, then carries no duplicate change.
  mocks.applyRuntimeMode.mockReset().mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await vi.waitFor(() => expect(mocks.applyRuntimeMode).toHaveBeenCalledOnce());
  const settledWait = awaitPendingRuntimeModeApply(target);
  finish(AsyncResult.success(undefined));
  const settledApplied = await settledWait;
  expect(settledApplied).toBe("approval-required");
  expect(readRuntimeModeChange(target, settledApplied ?? threadMode)).toBeUndefined();
});

it("keeps a newer pick when Apply finishes before Send checks in-flight Applies", async () => {
  let finish = (_result: AtomCommandResult<void, unknown>) => {};
  mocks.applyRuntimeMode.mockReset().mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const target = scopeThreadRef(environmentId, ThreadId.make("thread-settled-during-prep"));
  // Thread starts at approval-required; user applies full-access, then picks approval-required again.
  useComposerDraftStore.getState().setRuntimeMode(target, "full-access");
  await using _screen = await render(
    <PendingAccess threadId="thread-settled-during-prep" threadMode="approval-required" />,
  );

  // Click Apply ("full-access") while thread render still holds approval-required.
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await vi.waitFor(() => expect(mocks.applyRuntimeMode).toHaveBeenCalledOnce());
  // User picks approval-required again while Apply is in flight.
  useComposerDraftStore.getState().setRuntimeMode(target, "approval-required");
  // Apply settles BEFORE Send calls awaitPendingRuntimeModeApply (e.g. during attachment upload).
  finish(AsyncResult.success(undefined));
  await vi.waitFor(async () => {
    expect(await awaitPendingRuntimeModeApply(target)).toBeUndefined();
  });
  // Even with the stale render closure's "approval-required", Send sees full-access was committed.
  expect(readRuntimeModeChange(target, "approval-required")).toBe("approval-required");
});

it("discards a pending access level", async () => {
  pick("thread-discard");
  await using _screen = await render(<PendingAccess threadId="thread-discard" />);

  await page.getByRole("button", { name: "Keep the current access level" }).click();

  await expect.element(page.getByText("No pending change")).toBeInTheDocument();
});

it("tracks Apply in-flight state per thread", async () => {
  let finish = (_result: AtomCommandResult<void, unknown>) => {};
  mocks.applyRuntimeMode.mockReset().mockReturnValue(new Promise((resolve) => (finish = resolve)));
  pick("thread-a");
  pick("thread-b");
  await using screen = await render(<PendingAccess threadId="thread-a" />);

  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();

  await screen.rerender(<PendingAccess threadId="thread-b" />);
  await expect.element(page.getByRole("button", { name: "Apply", exact: true })).toBeEnabled();

  finish(AsyncResult.success(undefined));
});
