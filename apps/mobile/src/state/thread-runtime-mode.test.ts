import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ setRuntimeMode: vi.fn(), alert: vi.fn() }));
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: (_registry: unknown, command: (input: unknown) => unknown, input: unknown) =>
    command(input),
}));
vi.mock("./session", () => ({ readEnvironmentScope: () => true }));
vi.mock("./threads", () => ({ threadEnvironment: { setRuntimeMode: state.setRuntimeMode } }));
vi.mock("../components/ui/Dialog", () => ({ alert: state.alert }));

import { scopedThreadKey } from "../lib/scopedEntities";
import { selectThreadRuntimeMode } from "./thread-runtime-mode";
import { getComposerDraftSnapshot } from "./use-composer-drafts";

const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
const draftMode = () =>
  getComposerDraftSnapshot(scopedThreadKey(ref.environmentId, ref.threadId)).runtimeMode;

it("saves an access-level change on a thread without waiting for a send", async () => {
  state.setRuntimeMode.mockResolvedValueOnce(AsyncResult.success(undefined));
  selectThreadRuntimeMode(ref, "approval-required");

  expect(state.setRuntimeMode).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId: ref.environmentId,
      input: expect.objectContaining({ threadId: ref.threadId, runtimeMode: "approval-required" }),
    }),
  );
  // The thread now holds the mode, so no draft is left to resend or override it.
  await vi.waitFor(() => expect(draftMode()).toBeUndefined());
});

it("shows the thread's access level again when saving a change fails", async () => {
  state.setRuntimeMode.mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("offline"))));
  selectThreadRuntimeMode(ref, "auto-accept-edits");

  await vi.waitFor(() => expect(state.alert).toHaveBeenCalledTimes(1));
  expect(state.alert.mock.calls[0]?.[0]).toBe("Could not change the access level");
  expect(draftMode()).toBeUndefined();
});
