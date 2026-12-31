import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Option from "effect/Option";
import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSession } from "./session";
import { environmentShell } from "./shell";

import { useComposerDraftStore } from "../composerDraftStore";
import { enqueueOfflineSubmission, offlineOutbox, settleSentDraft } from "./offlineOutbox";

const environmentId = EnvironmentId.make("environment-offline");
const recent = { mode: "recent", tokens: 64_000 } as const;

it("waits for a live thread list before draining on reconnect", () => {
  const status = Atom.make<"cached" | "synchronizing" | "live">("cached");
  using _state = vi
    .spyOn(environmentCatalog, "stateAtom")
    .mockReturnValue(Atom.make(AsyncResult.success({ phase: "connected" })) as never);
  using _prepared = vi
    .spyOn(environmentSession, "preparedConnectionValueAtom")
    .mockReturnValue(Atom.make(Option.some({ environmentId })) as never);
  using _status = vi.spyOn(environmentShell, "statusAtom").mockReturnValue(status);
  using reconnect = vi.spyOn(offlineOutbox, "reconnect").mockResolvedValue(undefined);
  const { submission } = queue("thread-resync");
  try {
    appAtomRegistry.set(status, "synchronizing");
    expect(reconnect).not.toHaveBeenCalled();
    appAtomRegistry.set(status, "live");
    expect(reconnect).toHaveBeenCalledTimes(1);
  } finally {
    offlineOutbox.cancel(submission.input.commandId);
  }
});

function queue(name: string) {
  const threadRef = scopeThreadRef(environmentId, ThreadId.make(name));
  const store = useComposerDraftStore.getState();
  store.setPrompt(threadRef, "Switch and keep going");
  store.setContextCarry(threadRef, recent);
  const submission = {
    environmentId,
    serverId: environmentId,
    input: {
      commandId: CommandId.make(`command-${name}`),
      threadId: threadRef.threadId,
      message: {
        messageId: MessageId.make(`message-${name}`),
        origin: { kind: "user" as const },
        role: "user" as const,
        text: "Switch and keep going",
        attachments: [],
      },
      contextCarry: recent,
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
      dispatchMode: "queue" as const,
    },
  };
  expect(enqueueOfflineSubmission(submission, threadRef)).toBe(true);
  return { threadRef, submission, draft: () => store.getComposerDraft(threadRef) };
}

it("takes a delivered offline message's prompt and carry from the draft it left", () => {
  const { submission, draft } = queue("thread-offline-sent");
  // The chooser keeps showing the choice until the message reaches the server.
  expect(draft()?.contextCarry).toEqual(recent);
  settleSentDraft(submission);
  expect(draft()?.prompt ?? "").toBe("");
  expect(draft()?.contextCarry).toBeUndefined();
  offlineOutbox.cancel(submission.input.commandId);
});

it("keeps a draft edited while the offline message waited", () => {
  const { threadRef, submission, draft } = queue("thread-offline-edited");
  useComposerDraftStore.getState().setPrompt(threadRef, "A newer message");
  settleSentDraft(submission);
  expect(draft()?.prompt).toBe("A newer message");
  expect(draft()?.contextCarry).toEqual(recent);
  offlineOutbox.cancel(submission.input.commandId);
});

it.each([
  [
    "model",
    (threadRef: ReturnType<typeof queue>["threadRef"]) =>
      useComposerDraftStore.getState().setModelSelection(threadRef, {
        instanceId: ProviderInstanceId.make("codex"),
        model: "another-model",
      }),
  ],
  [
    "access",
    (threadRef: ReturnType<typeof queue>["threadRef"]) =>
      useComposerDraftStore.getState().setRuntimeMode(threadRef, "approval-required"),
  ],
] as const)(
  "does not offer a delivered text again after the %s changed meanwhile",
  (name, change) => {
    const { threadRef, submission, draft } = queue(`thread-offline-${name}`);
    change(threadRef);
    const { modelSelectionByProvider, runtimeMode } = draft()!;
    settleSentDraft(submission);
    expect(draft()).toMatchObject({ prompt: "", modelSelectionByProvider, runtimeMode });
    offlineOutbox.cancel(submission.input.commandId);
  },
);
