import { describe, expect, it } from "vite-plus/test";

import {
  ComposerContextId,
  EnvironmentId,
  MessageId,
  ScheduledTaskId,
  ThreadId,
  type TurnOrigin,
  UNKNOWN_SENDER_EVENT,
} from "@weave/contracts";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@weave/shared/composerContextReferences";

import {
  messageThreadParent,
  resolveUserMessageFileCards,
  resolveUserMessageGrouping,
  resolveUserMessagePresentation,
  nonUserMessageOrigin,
  senderCardDetails,
  systemSenderName,
} from "./userMessage.ts";

describe("resolveUserMessageGrouping", () => {
  const own = { role: "user", text: "hello" };

  it("groups only adjacent own messages", () => {
    expect(resolveUserMessageGrouping(own, own, own)).toEqual({
      groupedWithPrevious: true,
      groupedWithNext: true,
      continuesSteer: false,
    });
    expect(resolveUserMessageGrouping(own, undefined, own)).toMatchObject({
      groupedWithPrevious: false,
      groupedWithNext: true,
    });
    for (const boundary of [
      undefined,
      { ...own, role: "assistant" },
      { ...own, createdBy: "agent" as const },
      { ...own, createdBy: "agent" as const, creationSource: "server" as const },
      { ...own, scheduledTaskId: ScheduledTaskId.make("task") },
    ]) {
      expect(resolveUserMessageGrouping(own, boundary, boundary)).toEqual({
        groupedWithPrevious: false,
        groupedWithNext: false,
        continuesSteer: false,
      });
      expect(resolveUserMessageGrouping(boundary, own, own)).toEqual({
        groupedWithPrevious: false,
        groupedWithNext: false,
        continuesSteer: false,
      });
    }
  });

  it("shows one label for consecutive steers, including promoted queued messages", () => {
    for (const inputIntent of ["steer", "promoted_queued_to_steer"] as const) {
      const steer = { ...own, inputIntent };
      expect(
        resolveUserMessageGrouping(steer, { ...own, inputIntent: "steer" }, undefined)
          .continuesSteer,
      ).toBe(true);
      expect(
        resolveUserMessageGrouping(
          steer,
          { ...own, inputIntent: "promoted_queued_to_steer" },
          undefined,
        ).continuesSteer,
      ).toBe(true);
      expect(resolveUserMessageGrouping(steer, own, undefined).continuesSteer).toBe(false);
      expect(resolveUserMessageGrouping(own, steer, undefined).continuesSteer).toBe(false);
    }
  });
});

describe("resolveUserMessageFileCards", () => {
  const file = {
    type: "file" as const,
    id: "report",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
  };
  const record = {
    ...file,
    version: 1 as const,
    kind: "file" as const,
    contextId: ComposerContextId.make("report"),
    label: file.name,
    attachmentId: file.id,
  };
  const context = { version: 1 as const, records: [record] };
  const reference = "[report.pdf](weave-context://v1/file/report)";

  it("shows file cards for bare attachments and bound file references", () => {
    for (const text of ["", " \n", reference]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toEqual([file]);
    }
    expect(
      resolveUserMessageFileCards({
        text: `${reference}\n${reference}`,
        attachments: [file],
        context,
      }),
    ).toEqual([file]);
  });

  it("keeps words and unavailable or non-file references in the bubble", () => {
    for (const text of [
      `read ${reference}`,
      "[missing.pdf](weave-context://v1/file/missing)",
      "[report.pdf](weave-context://v1/mention/report)",
    ]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toBeNull();
    }
    expect(resolveUserMessageFileCards({ text: reference, attachments: [file] })).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [file],
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "file",
              contextId: record.contextId,
              label: file.name,
              payload: {},
            },
          ],
        },
      }),
    ).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [{ ...file, id: "other" }],
        context,
      }),
    ).toBeNull();
  });

  it("keeps media, unknown attachments, and empty messages out of the file cards", () => {
    const media = [
      { ...file, type: "image" as const, name: "photo.png", mimeType: "image/png" },
      { ...file, name: "photo.png", mimeType: "application/octet-stream" },
      { ...file, name: "clip.mp4", mimeType: "video/mp4" },
      { ...file, name: "clip.mov", mimeType: "application/octet-stream" },
      { ...file, name: "voice.mp3", mimeType: "audio/mpeg" },
      { ...file, type: "future" },
    ];
    expect(resolveUserMessageFileCards({ text: "", attachments: [] })).toBeNull();
    for (const attachment of media) {
      expect(resolveUserMessageFileCards({ text: "", attachments: [attachment] })).toBeNull();
      expect(resolveUserMessageFileCards({ text: "", attachments: [file, attachment] })).toBeNull();
    }
  });
});

describe("resolveUserMessagePresentation", () => {
  const legacyText = "[Triggered by schedule task: Daily audit]\n\nCheck for crashes.\n";

  it("preserves user-written and assistant-quoted schedule headers", () => {
    for (const message of [
      { role: "user", createdBy: "user" as const },
      { role: "user" },
      { role: "assistant", createdBy: "agent" as const },
    ]) {
      expect(resolveUserMessagePresentation({ ...message, text: legacyText })).toEqual({
        text: legacyText,
        attribution: null,
        scheduledTaskId: undefined,
      });
    }
  });

  it("hides the prompt that stands in for an attachment-only message", () => {
    for (const text of [
      ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
      `Ultrathink:\n${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`,
    ]) {
      expect(resolveUserMessagePresentation({ role: "user", text })).toEqual({
        text: "",
        attribution: null,
        scheduledTaskId: undefined,
      });
    }
  });

  it("attributes older server-sent restart continuations to the app, not another agent", () => {
    const text = "Note: the Weave server restarted.";
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "agent",
        creationSource: "server",
        text,
      }),
    ).toMatchObject({ attribution: "weave" });
    for (const creationSource of ["mcp", "provider"] as const) {
      expect(
        resolveUserMessagePresentation({ role: "user", createdBy: "agent", creationSource, text }),
      ).toMatchObject({ attribution: "agent" });
    }
  });

  it("attributes server-delivered thread messages to their sender", () => {
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "agent",
        creationSource: "server",
        origin: {
          kind: "thread",
          event: "message",
          title: "Helper",
          threadId: ThreadId.make("thread:helper"),
          environmentId: EnvironmentId.make("local"),
        },
        text: "from: user\nDone.",
      }),
    ).toMatchObject({
      attribution: "agent",
      text: "from: user\nDone.",
      sender: { title: "Helper", threadId: "thread:helper" },
    });
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "agent",
        creationSource: "server",
        delegatedCompletion: { taskIds: [] },
        text: "Delegated tasks finished.",
      }),
    ).toMatchObject({ attribution: "agent" }); // A server without structured origins names a linked environment's sender this way.
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "agent",
        creationSource: "mcp",
        linkedSender: {
          environmentId: EnvironmentId.make("linked"),
          threadId: ThreadId.make("thread:linked-lead"),
          title: "Release lead",
        },
        text: "Linked review finished.",
      }),
    ).toMatchObject({
      attribution: "agent",
      sender: { title: "Release lead", threadId: "thread:linked-lead", environmentId: "linked" },
    });
  });

  it("preserves raw historical schedule messages without inferring an origin", () => {
    for (const trigger of ["scheduled", "manual"]) {
      expect(
        resolveUserMessagePresentation({
          id: `scheduled-task-message:task:daily-audit:1788661140000:${trigger}`,
          role: "user",
          createdBy: "user",
          text: legacyText,
        }),
      ).toEqual({
        text: legacyText,
        attribution: null,
        scheduledTaskId: undefined,
      });
    }
  });
});

describe("senderCardDetails", () => {
  const receiver = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("lead") };
  const fromThread = (fields: Partial<Extract<TurnOrigin, { kind: "thread" }>> = {}) =>
    ({
      kind: "thread",
      title: "Matrix L2",
      threadId: ThreadId.make("sender"),
      environmentId: EnvironmentId.make("local"),
      event: "message",
      ...fields,
    }) as const;
  const topLevel = {
    delegatedFrom: null,
    lineage: {
      parentThreadId: null,
      rootThreadId: ThreadId.make("sender"),
      relationshipToParent: null,
    },
  };
  const subagentOf = (parentThreadId: ThreadId) => ({
    delegatedFrom: null,
    lineage: {
      parentThreadId,
      rootThreadId: parentThreadId,
      relationshipToParent: "subagent" as const,
    },
  });
  const delegatedBy = (threadId: ThreadId) => ({
    delegatedFrom: { environmentId: receiver.environmentId, threadId, title: "Lead" },
    lineage: {
      parentThreadId: null,
      rootThreadId: ThreadId.make("sender"),
      relationshipToParent: null,
    },
  });

  it.each([
    [
      "the receiver's subagent",
      fromThread(),
      subagentOf(receiver.threadId),
      "Message from your subagent",
    ],
    [
      "the receiver's delegated task",
      fromThread(),
      delegatedBy(receiver.threadId),
      "Message from your subagent",
    ],
    [
      "another thread's child",
      fromThread(),
      subagentOf(ThreadId.make("other")),
      "Message from another thread's subagent",
    ],
    [
      "another thread's delegated task",
      fromThread(),
      delegatedBy(ThreadId.make("other")),
      "Message from subagent of Lead",
    ],
    ["a top-level peer", fromThread(), topLevel, "Message from thread"],
    ["an unloaded peer", fromThread(), null, "Message from thread"],
    [
      "a same-id subagent on another environment",
      fromThread({ environmentId: EnvironmentId.make("remote") }),
      subagentOf(receiver.threadId),
      "Message from another thread's subagent",
    ],
    [
      "a child's reply",
      fromThread({ event: "reply" }),
      subagentOf(receiver.threadId),
      "Reply from your subagent",
    ],
    [
      "an idle child whose shell the client never loaded",
      fromThread({ relationship: "child" }),
      null,
      "Message from your subagent",
    ],
    [
      "a peer answering a message",
      fromThread({ replyToMessageId: MessageId.make("question") }),
      null,
      "Reply from thread",
    ],
  ] as const)("labels a message from %s", (_name, origin, senderShell, label) => {
    const parent = messageThreadParent(origin, senderShell);
    expect(senderCardDetails(origin, "  First line\r\nFull message", receiver, parent)).toEqual({
      label,
      name: "Matrix L2",
      preview: "First line",
    });
  });

  it("names an archived peer's parent from link metadata and keeps the peer's own title", () => {
    const origin = fromThread();
    const parent = messageThreadParent(origin, null, {
      threadId: ThreadId.make("other"),
      title: "Release lead",
    });
    expect(senderCardDetails(origin, "Done", receiver, parent)).toEqual({
      label: "Message from subagent of Release lead",
      name: "Matrix L2",
      preview: "Done",
    });
  });

  it("shows a comment's check as Weavewing's, by what it asks and not by its first line", () => {
    const message = {
      id: "message:comment-check:fork:1",
      role: "user",
      createdBy: "system",
      origin: { kind: "user" },
      text: "## Comments\nThis is the first comment.\n\n## Your task\nYou are a background check for comment #3. A fast model gave the answer.",
    } as const;
    expect(resolveUserMessagePresentation(message).attribution).toBe("weave");
    expect(senderCardDetails(nonUserMessageOrigin(message)!, message.text, receiver, null)).toEqual(
      {
        label: "Weavewing · comment check",
        preview: "Check the answer to comment #3",
      },
    );
    expect(nonUserMessageOrigin({ ...message, id: "message:reply" })).toBeNull();
    // A client may pick any id, but never writes as the system.
    const forged = { ...message, createdBy: "user" } as const;
    expect(nonUserMessageOrigin(forged)).toBeNull();
    expect(resolveUserMessagePresentation(forged).attribution).toBeNull();
  });

  it("never puts Weavewing's name on a message whose writer nobody knows", () => {
    const unknown = { kind: "system", event: UNKNOWN_SENDER_EVENT } as const;
    expect(senderCardDetails(unknown, "Yes, deploy.", receiver, null)).toEqual({
      label: "Unknown sender",
      preview: "Yes, deploy.",
    });
    expect(systemSenderName(unknown)).toBe("Unknown sender");
    expect(systemSenderName({ kind: "system", event: "goal update" })).toBe("Weavewing");
  });

  it("labels non-thread senders without a thread chip", () => {
    expect(
      senderCardDetails(
        { kind: "scheduled-task", title: "Daily audit" },
        "Check it.\nDetails",
        receiver,
        null,
      ),
    ).toEqual({ label: "Automation", name: "Daily audit", preview: "Check it." });
    expect(
      senderCardDetails({ kind: "wake", detail: "Resume work" }, "Go on.", receiver, null),
    ).toEqual({ label: "Agent's own wake", name: "Resume work", preview: "Go on." });
    // The thread it waited for did not send it.
    const wake = {
      kind: "wake",
      detail: "thread “Price list” finished",
      awaitedThreadId: ThreadId.make("awaited"),
    } as const;
    const { sender, attribution } = resolveUserMessagePresentation({
      role: "user",
      text: "Go on.",
      origin: wake,
    });
    expect([sender, attribution]).toEqual([undefined, "weave"]);
    expect(senderCardDetails({ kind: "system", event: "agent API" }, " ", receiver, null)).toEqual({
      label: "Program outside Weavewing",
      preview: "",
    });
  });

  it("shows a generated summary in place of the first line", () => {
    const origin = { kind: "scheduled-task", title: "Daily audit" } as const;
    expect(
      senderCardDetails(origin, "## Report\nAll good", receiver, null, "Done: audit clean"),
    ).toMatchObject({ preview: "Done: audit clean" });
    expect(senderCardDetails(origin, "## Report\nAll good", receiver, null, "")).toMatchObject({
      preview: "## Report",
    });
  });
});
