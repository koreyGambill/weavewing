import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, type RuntimeMode, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  applyRuntimeMode: vi.fn<(value: unknown) => Promise<AtomCommandResult<unknown, unknown>>>(),
  liveRuntimeMode: null as RuntimeMode | null,
  liveSequence: null as number | null,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => (value: unknown) => mocks.applyRuntimeMode(value)) as never,
}));
vi.mock(import("../../state/shell"), async (importOriginal) => ({
  ...(await importOriginal()),
  environmentShell: {
    stateValueAtom: () =>
      Atom.make(() => ({
        snapshot:
          mocks.liveSequence === null
            ? Option.none()
            : Option.some({ snapshotSequence: mocks.liveSequence }),
      })),
  } as never,
}));
vi.mock(import("../../state/threads"), async (importOriginal) => ({
  ...(await importOriginal()),
  environmentThreadShells: {
    threadShellAtom: () =>
      Atom.make(() =>
        mocks.liveRuntimeMode === null ? null : { runtimeMode: mocks.liveRuntimeMode },
      ),
  } as never,
}));

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { ComposerBannerStack } from "./ComposerBannerStack";
import {
  awaitPendingRuntimeModeApply,
  pendingRuntimeModeBannerItem,
  readRuntimeModeChange,
  releaseRuntimeModeChange,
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
  expect(readRuntimeModeChange(target, threadMode)).toEqual({
    runtimeModeChange: "approval-required",
    expectedRuntimeMode: "full-access",
  });

  // 1. Apply fails: a concurrent Send waits for Apply and still carries the pending pick.
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await vi.waitFor(() => expect(mocks.applyRuntimeMode).toHaveBeenCalledOnce());
  const failedWait = awaitPendingRuntimeModeApply(target);
  finish(AsyncResult.failure(Cause.fail(new Error("offline"))));
  const failedApplied = await failedWait;
  expect(failedApplied).toBeUndefined();
  expect(readRuntimeModeChange(target, failedApplied ?? threadMode)).toEqual({
    runtimeModeChange: "approval-required",
    expectedRuntimeMode: "full-access",
  });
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
  expect(readRuntimeModeChange(target, applied ?? threadMode)).toEqual({
    runtimeModeChange: "approval-required",
    expectedRuntimeMode: "auto-accept-edits",
  });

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

it("keeps a newer pick when Apply finishes before Send checks in-flight Applies, and trusts newer projections by sequence", async () => {
  let finish = (_result: AtomCommandResult<unknown, unknown>) => {};
  mocks.applyRuntimeMode.mockReset().mockReturnValue(new Promise((resolve) => (finish = resolve)));
  mocks.liveRuntimeMode = "approval-required";
  mocks.liveSequence = 9;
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
  // Apply settles at sequence 10 BEFORE Send checks in-flight Applies, while shell is still at 9.
  finish(AsyncResult.success({ sequence: 10 }));
  await vi.waitFor(async () => {
    expect(await awaitPendingRuntimeModeApply(target)).toBeUndefined();
  });
  // Shell sequence 9 < receipt sequence 10 -> Apply's full-access is authoritative, so approval-required rides.
  expect(readRuntimeModeChange(target, "approval-required")).toEqual({
    runtimeModeChange: "approval-required",
    expectedRuntimeMode: "full-access",
  });

  // Another device later returns the thread to full-access at sequence 11 -> newer projection wins.
  mocks.liveRuntimeMode = "full-access";
  mocks.liveSequence = 11;
  expect(readRuntimeModeChange(target, "approval-required")).toEqual({
    runtimeModeChange: "approval-required",
    expectedRuntimeMode: "full-access",
  });

  // And if the newer projection at sequence 12 returned to approval-required, a matching pick is a no-op.
  mocks.liveRuntimeMode = "approval-required";
  mocks.liveSequence = 12;
  expect(readRuntimeModeChange(target, "full-access")).toBeUndefined();

  // Replaying an older receipt (sequence 13) must not overwrite a newer committed receipt (14).
  mocks.liveRuntimeMode = "approval-required";
  mocks.liveSequence = 13;
  releaseRuntimeModeChange(target, "full-access", 14);
  releaseRuntimeModeChange(target, "approval-required", 13);
  useComposerDraftStore.getState().setRuntimeMode(target, "approval-required");
  expect(readRuntimeModeChange(target, "approval-required")).toEqual({
    runtimeModeChange: "approval-required",
    expectedRuntimeMode: "full-access",
  });

  mocks.liveRuntimeMode = null;
  mocks.liveSequence = null;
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
