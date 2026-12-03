import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  applyRuntimeMode: vi.fn(),
  alert: vi.fn(),
  liveRuntimeMode: null as
    | "approval-required"
    | "auto-accept-edits"
    | "auto"
    | "full-access"
    | null,
  liveSequence: null as number | null,
}));
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: (_registry: unknown, command: (input: unknown) => unknown, input: unknown) =>
    command(input),
}));
vi.mock("./session", () => ({ readEnvironmentScope: () => true }));
vi.mock("./shell", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentShell: {
      stateValueAtom: () =>
        Atom.make(() => ({
          snapshot:
            state.liveSequence === null
              ? Option.none()
              : Option.some({ snapshotSequence: state.liveSequence }),
        })),
    },
  };
});
vi.mock("./threads", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentThreadShells: {
      threadShellAtom: () =>
        Atom.make(() =>
          state.liveRuntimeMode === null ? null : { runtimeMode: state.liveRuntimeMode },
        ),
    },
    threadEnvironment: { applyRuntimeMode: state.applyRuntimeMode },
  };
});
vi.mock("../components/ui/Dialog", () => ({ alert: state.alert }));

import { scopedThreadKey } from "../lib/scopedEntities";
import {
  applyThreadRuntimeMode,
  awaitPendingThreadRuntimeModeApply,
  isApplyingThreadRuntimeMode,
  pendingThreadRuntimeMode,
  recordCommittedThreadRuntimeMode,
  resolveCommittedThreadRuntimeMode,
} from "./thread-runtime-mode";
import { getComposerDraftSnapshot, updateComposerDraftSettings } from "./use-composer-drafts";

const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
const draftMode = () => getComposerDraftSnapshot(threadKey).runtimeMode;

it("treats only a pick that differs from the thread's access level as pending", () => {
  expect(pendingThreadRuntimeMode(undefined, "full-access")).toBeUndefined();
  expect(pendingThreadRuntimeMode("full-access", "full-access")).toBeUndefined();
  expect(pendingThreadRuntimeMode("approval-required", "full-access")).toBe("approval-required");
});

it("applies a pending access level to the thread and then clears it", async () => {
  state.applyRuntimeMode.mockResolvedValueOnce(AsyncResult.success(undefined));
  updateComposerDraftSettings(threadKey, { runtimeMode: "approval-required" });

  await applyThreadRuntimeMode(ref, "approval-required");

  expect(state.applyRuntimeMode).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId: ref.environmentId,
      input: expect.objectContaining({ threadId: ref.threadId, runtimeMode: "approval-required" }),
    }),
  );
  expect(draftMode()).toBeUndefined();
});

it("waits for an in-flight Apply before resolving Send, preserving newer picks and failed Applies", async () => {
  let finish = (_result: unknown) => {};
  state.applyRuntimeMode.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  updateComposerDraftSettings(threadKey, { runtimeMode: "auto-accept-edits" });

  const applying = applyThreadRuntimeMode(ref, "auto-accept-edits");
  expect(isApplyingThreadRuntimeMode(threadKey)).toBe(true);

  // A duplicate tap while Apply is in flight does not dispatch a second command.
  state.applyRuntimeMode.mockClear();
  await applyThreadRuntimeMode(ref, "auto-accept-edits");
  expect(state.applyRuntimeMode).not.toHaveBeenCalled();

  // Failure leaves the pick pending so a waiting Send still carries it.
  const failedWait = awaitPendingThreadRuntimeModeApply(threadKey);
  finish(AsyncResult.failure(Cause.fail(new Error("offline"))));
  const failedApplied = await failedWait;
  await applying;
  expect(isApplyingThreadRuntimeMode(threadKey)).toBe(false);
  expect(failedApplied).toBeUndefined();
  expect(state.alert.mock.calls[0]?.[0]).toBe("Could not apply the access level");
  expect(pendingThreadRuntimeMode(draftMode(), failedApplied ?? "full-access")).toBe(
    "auto-accept-edits",
  );

  // A newer narrower pick made while Apply is in flight survives settlement.
  state.applyRuntimeMode.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const applyingBroader = applyThreadRuntimeMode(ref, "auto-accept-edits");
  updateComposerDraftSettings(threadKey, { runtimeMode: "approval-required" });
  const newerPickWait = awaitPendingThreadRuntimeModeApply(threadKey);
  finish(AsyncResult.success(undefined));
  const applied = await newerPickWait;
  await applyingBroader;
  expect(applied).toBe("auto-accept-edits");
  expect(pendingThreadRuntimeMode(draftMode(), applied ?? "full-access")).toBe("approval-required");

  // Even when Apply finishes BEFORE Send awaits it, resolveCommittedThreadRuntimeMode keeps the
  // committed Apply mode while the shell sequence is still behind the receipt sequence.
  state.liveRuntimeMode = "approval-required";
  state.liveSequence = 9;
  state.applyRuntimeMode.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  updateComposerDraftSettings(threadKey, { runtimeMode: "full-access" });
  const applyingFull = applyThreadRuntimeMode(ref, "full-access");
  updateComposerDraftSettings(threadKey, { runtimeMode: "approval-required" });
  finish(AsyncResult.success({ sequence: 10 }));
  await applyingFull;
  expect(await awaitPendingThreadRuntimeModeApply(threadKey)).toBeUndefined();
  const committedWhileLagging = resolveCommittedThreadRuntimeMode(ref, "approval-required");
  expect(committedWhileLagging).toBe("full-access");
  expect(pendingThreadRuntimeMode(draftMode(), committedWhileLagging)).toBe("approval-required");

  // Once a newer projection arrives (sequence >= receipt) showing another device returned the
  // thread to approval-required, the cache is cleared and the newer projection wins.
  state.liveRuntimeMode = "approval-required";
  state.liveSequence = 11;
  expect(resolveCommittedThreadRuntimeMode(ref, "full-access")).toBe("approval-required");

  // Replaying an older receipt (sequence 10) must not overwrite a newer committed receipt (11).
  state.liveRuntimeMode = "approval-required";
  state.liveSequence = 10;
  recordCommittedThreadRuntimeMode(ref, "full-access", 11);
  recordCommittedThreadRuntimeMode(ref, "approval-required", 10);
  expect(resolveCommittedThreadRuntimeMode(ref, "approval-required")).toBe("full-access");
  expect(
    pendingThreadRuntimeMode(
      "approval-required",
      resolveCommittedThreadRuntimeMode(ref, "approval-required"),
    ),
  ).toBe("approval-required");

  state.liveRuntimeMode = null;
  state.liveSequence = null;
});
