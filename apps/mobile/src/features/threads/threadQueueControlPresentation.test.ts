import { ComposerContextId } from "@weave/contracts";
import { formatAssistantCitationHref } from "@weave/shared/assistantCitations";
import { formatComposerContextReference } from "@weave/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import {
  queuedWakeSenderLabel,
  resolveThreadQueueRowControls,
} from "./threadQueueControlPresentation";

describe("threadQueueControlPresentation", () => {
  it("can send newest context when idle but cannot promote it into an active turn", () => {
    const input = { busy: false, hasSideChatRefresh: true, text: "Queued message" };
    expect(
      resolveThreadQueueRowControls({ ...input, canSendNow: false, canPromoteToSteer: true })
        .canSend,
    ).toBe(false);
    expect(
      resolveThreadQueueRowControls({ ...input, canSendNow: true, canPromoteToSteer: false })
        .canSend,
    ).toBe(true);
  });
  it.each([
    { busy: false, isEditing: false, expected: true },
    { busy: true, isEditing: false, expected: false },
    { busy: false, isEditing: true, expected: false },
  ])(
    "gates sending a stopped thread's queued message with $busy busy and $isEditing editing",
    ({ busy, isEditing, expected }) => {
      const controls = resolveThreadQueueRowControls({
        busy,
        isEditing,
        canPromoteToSteer: false,
        canSendNow: true,
        text: "Queued message",
      });

      expect(controls.canSend).toBe(expected);
    },
  );

  it("keeps a message for another provider out of the running turn", () => {
    const controls = resolveThreadQueueRowControls({
      busy: false,
      canSendNow: false,
      canPromoteToSteer: true,
      switchesProvider: true,
      text: "Continue on Claude",
    });

    expect(controls.canSend).toBe(false);
    expect(controls.sendHint).toBe("Starts on its new provider when the current run ends");
  });

  it("shows an assistant quote as its quoted text", () => {
    const href = formatAssistantCitationHref({
      version: 1,
      environmentId: "environment:test" as never,
      threadId: "thread:test" as never,
      messageId: "message:assistant" as never,
      text: "Retry the sync after the lock clears.",
      start: 0,
      end: 37,
      prefix: "",
      suffix: "",
    });
    const controls = resolveThreadQueueRowControls({
      busy: false,
      canPromoteToSteer: true,
      canSendNow: false,
      text: `[Assistant quote](${href}) Can we add a backoff here?`,
    });

    expect(controls.displayText).toBe(
      "Retry the sync after the lock clears. Can we add a backoff here?",
    );
  });

  it("shows context chips by their labels", () => {
    const environment = formatComposerContextReference({
      kind: "environment",
      contextId: ComposerContextId.make("environment_mac"),
      label: "MacBook",
    });
    const file = formatComposerContextReference({
      kind: "file",
      contextId: ComposerContextId.make("report"),
      label: "report.pdf",
    });
    const image = formatComposerContextReference({
      kind: "image",
      contextId: ComposerContextId.make("screenshot"),
      label: "screenshot.png",
    });

    expect(
      resolveThreadQueueRowControls({
        busy: false,
        canPromoteToSteer: true,
        canSendNow: false,
        text: `Check ${environment} for ${file} ${image} `,
      }).displayText,
    ).toBe("Check MacBook for report.pdf screenshot.png");
  });

  it("keeps the row already open in the composer from being reopened or steered", () => {
    const editing = resolveThreadQueueRowControls({
      busy: false,
      canPromoteToSteer: true,
      canSendNow: false,
      isEditing: true,
      text: "Being edited",
    });

    expect(editing.isEditing).toBe(true);
    expect(editing.canEdit).toBe(false);
    expect(editing.canSend).toBe(false);
    expect(editing.canDismiss).toBe(true);
  });
});

describe("queuedWakeSenderLabel", () => {
  it("names a queued wake and what it waits on, and leaves other senders alone", () => {
    expect(queuedWakeSenderLabel({ kind: "wake", detail: "Check the deploy" })).toBe(
      "Wake · Check the deploy",
    );
    expect(queuedWakeSenderLabel({ kind: "wake", detail: " " })).toBe("Wake");
    expect(queuedWakeSenderLabel({ kind: "system", event: "message" })).toBeNull();
    expect(queuedWakeSenderLabel(undefined)).toBeNull();
  });
});
