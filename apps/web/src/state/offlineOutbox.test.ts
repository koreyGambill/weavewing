import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { useComposerDraftStore } from "../composerDraftStore";
import { enqueueOfflineSubmission, offlineOutbox, settleSentDraft } from "./offlineOutbox";

const environmentId = EnvironmentId.make("environment-offline");
const recent = { mode: "recent", tokens: 64_000 } as const;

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
