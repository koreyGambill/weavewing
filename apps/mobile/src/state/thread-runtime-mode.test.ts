import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ applyRuntimeMode: vi.fn(), alert: vi.fn() }));
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: (_registry: unknown, command: (input: unknown) => unknown, input: unknown) =>
    command(input),
}));
vi.mock("./session", () => ({ readEnvironmentScope: () => true }));
vi.mock("./threads", () => ({ threadEnvironment: { applyRuntimeMode: state.applyRuntimeMode } }));
vi.mock("../components/ui/Dialog", () => ({ alert: state.alert }));

import { scopedThreadKey } from "../lib/scopedEntities";
import {
  applyThreadRuntimeMode,
  isApplyingThreadRuntimeMode,
  pendingThreadRuntimeMode,
} from "./thread-runtime-mode";
import { getComposerDraftSnapshot, updateComposerDraftSettings } from "./use-composer-drafts";

const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
const draftMode = () => getComposerDraftSnapshot(threadKey).runtimeMode;

it("treats only a pick that differs from the thread's access level as pending", () => {
  expect(pendingThreadRuntimeMode(threadKey, undefined, "full-access")).toBeUndefined();
  expect(pendingThreadRuntimeMode(threadKey, "full-access", "full-access")).toBeUndefined();
  expect(pendingThreadRuntimeMode(threadKey, "approval-required", "full-access")).toBe(
    "approval-required",
  );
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

it("keeps a send from carrying the access level while Apply saves it, and after a failed Apply", async () => {
  let finish = (_result: unknown) => {};
  state.applyRuntimeMode.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  updateComposerDraftSettings(threadKey, { runtimeMode: "auto-accept-edits" });

  const applying = applyThreadRuntimeMode(ref, "auto-accept-edits");
  expect(isApplyingThreadRuntimeMode(threadKey)).toBe(true);
  expect(pendingThreadRuntimeMode(threadKey, draftMode(), "full-access")).toBeUndefined();

  // A duplicate tap while Apply is in flight does not dispatch a second command.
  state.applyRuntimeMode.mockClear();
  await applyThreadRuntimeMode(ref, "auto-accept-edits");
  expect(state.applyRuntimeMode).not.toHaveBeenCalled();

  finish(AsyncResult.failure(Cause.fail(new Error("offline"))));
  await applying;
  expect(isApplyingThreadRuntimeMode(threadKey)).toBe(false);
  expect(state.alert.mock.calls[0]?.[0]).toBe("Could not apply the access level");
  expect(pendingThreadRuntimeMode(threadKey, draftMode(), "full-access")).toBe("auto-accept-edits");
});
