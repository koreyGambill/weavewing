import { describe, expect, it } from "vite-plus/test";

import { composerPlaceholder, resolveComposerSendPresentation } from "./composerSendPresentation";

const idle = {
  editingQueuedMessage: false,
  running: false,
  canSteer: false,
  followUpBehavior: "queue",
  deliveryDeferred: false,
} as const;

describe("resolveComposerSendPresentation", () => {
  it("shows the outbox action when delivery is deferred", () => {
    const presentation = resolveComposerSendPresentation({ ...idle, deliveryDeferred: true });
    expect(presentation.label).toBe("Queue");
    expect(presentation.icon).toBe("tray.and.arrow.up");
    expect(resolveComposerSendPresentation(idle).icon).toBe("arrow.up");
  });

  it("never promises steering the provider cannot do", () => {
    const presentation = resolveComposerSendPresentation({
      ...idle,
      running: true,
      canSteer: false,
      followUpBehavior: "steer",
    });

    expect(presentation.label).toBe("Queue");
    expect(presentation.action).toBe("queue");
    expect(presentation.alternate).toBeNull();
    expect(presentation.offersFollowUpChoice).toBe(false);
  });

  it("queues a message that needs its own turn with no steering shortcut", () => {
    const input = {
      ...idle,
      running: true,
      canSteer: true,
      followUpBehavior: "steer",
      startsOwnTurn: true,
    } as const;
    expect(resolveComposerSendPresentation(input)).toMatchObject({
      action: "queue",
      alternate: null,
      offersFollowUpChoice: false,
    });
  });
});

describe("composerPlaceholder", () => {
  const waiting = "Message for Claude, sent when this run ends";

  it("says a send for another provider waits, even over a pending approval", () => {
    expect(composerPlaceholder({ waitPlaceholder: waiting, approval: null })).toBe(waiting);
    expect(
      composerPlaceholder({ waitPlaceholder: waiting, approval: { supportsFeedback: true } }),
    ).toBe(waiting);
  });

  it("keeps the approval prompts for a send that answers the approval", () => {
    expect(
      composerPlaceholder({ waitPlaceholder: null, approval: { supportsFeedback: true } }),
    ).toBe("Send feedback to decline this request");
    expect(composerPlaceholder({ waitPlaceholder: null, approval: {} })).toBe(
      "Send a message to decline and redirect the agent",
    );
    expect(composerPlaceholder({ waitPlaceholder: null, approval: null })).toBe("Ask anything");
  });
});
