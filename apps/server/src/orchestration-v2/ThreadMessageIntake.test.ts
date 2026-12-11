import * as DocumentText from "../provider/DocumentText.ts";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  CommandId,
  EventId,
  MessageId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  ComposerContextId,
  type OrchestrationV2Command,
  type PageAnswerContextRecord,
  type WaitingItemContextRecord,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2StoredEvent,
  type UserInputAttachments,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import {
  createAttachmentId,
  createPendingAttachmentId,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { ThreadWorkspace } from "../threadWorkspace/ThreadWorkspace.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorDispatchError,
} from "./Orchestrator.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import { dispatchCommand } from "./ThreadMessageIntake.ts";
import type { DiscussNote } from "../threadWorkspace/questionDelivery.ts";
import { formatComposerContextReference } from "@weave/shared/composerContextReferences";

const discussedWork: Array<{
  readonly messageId: string;
  readonly questionIds: ReadonlyArray<string>;
  readonly taskIds: ReadonlyArray<string>;
}> = [];
// The notes each accepted message took off, the notes a queued run's message carries, and the
// notes put back on cards.
const discussNotes = {
  takenOff: [] as Array<ReadonlyArray<DiscussNote>>,
  queued: [] as ReadonlyArray<DiscussNote>,
  restored: [] as Array<ReadonlyArray<DiscussNote>>,
};
const layerWorkspace = Layer.mock(ThreadWorkspace)({
  markDiscussed: ({ messageId, questionIds, taskIds, notes }) =>
    Effect.sync(() => {
      discussedWork.push({ messageId, questionIds, taskIds });
      discussNotes.takenOff.push(notes ?? []);
    }),
  queuedRunDiscussNotes: () => Effect.succeed(discussNotes.queued),
  restoreDiscussNotes: (_threadId, notes) =>
    Effect.sync(() => void discussNotes.restored.push(notes)),
});

const layerIntakeTest = ServerConfig.layerTest(process.cwd(), {
  prefix: "weave-question-intake-",
}).pipe(
  Layer.provideMerge(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(layerWorkspace),
);

const layerFailingDispatchHandler =
  (captured: OrchestrationV2ServerCommand[]) => (command: OrchestrationV2ServerCommand) => {
    captured.push(command);
    return Effect.fail(
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Stop after intake",
      }),
    );
  };

const layerFailingDispatch = (captured: OrchestrationV2ServerCommand[]) =>
  Layer.mock(ThreadManagementService.ThreadManagementService)({
    dispatch: layerFailingDispatchHandler(captured),
  });

const NOW = DateTime.makeUnsafe("2026-09-13T00:00:00.000Z");

const answeredRespondEvents = (input: {
  readonly threadId: ThreadId;
  readonly requestId: string;
  readonly attachmentsByQuestionId: UserInputAttachments;
}): OrchestrationV2StoredEvent[] => [
  {
    sequence: 1,
    commandId: null,
    event: {
      id: EventId.make("evt-recorded-answer"),
      type: "turn-item.updated",
      threadId: input.threadId,
      occurredAt: NOW,
      payload: {
        id: TurnItemId.make("item-recorded-answer"),
        type: "user_input_request",
        threadId: input.threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: null,
        completedAt: NOW,
        updatedAt: NOW,
        requestId: RuntimeRequestId.make(input.requestId),
        questions: [],
        questionAnswer: {
          requestId: input.requestId,
          answers: {},
          attachmentsByQuestionId: input.attachmentsByQuestionId,
        },
      },
    },
  },
];

it.effect("claims question uploads and passes readable paths through the V2 request command", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const id = ChatAttachmentId.make(createPendingAttachmentId()!);
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${id}.png`),
      new Uint8Array([1, 2, 3]),
    );
    const captured: OrchestrationV2ServerCommand[] = [];
    yield* dispatchCommand({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer-1"),
      threadId: ThreadId.make("thread-answer"),
      requestId: RuntimeRequestId.make("request-1"),
      answers: { q: ["Selected option"] },
      attachmentsByQuestionId: {
        q: [{ type: "image", id, name: "screen.png", mimeType: "image/png", sizeBytes: 3 }],
      },
    }).pipe(Effect.provide(layerFailingDispatch(captured)), Effect.result);
    expect(captured).toHaveLength(1);
    const command = captured[0]!;
    expect(command.type).toBe("runtime-request.respond");
    if (command.type !== "runtime-request.respond") return;
    const attachment = command.attachmentsByQuestionId?.q?.[0];
    expect(attachment).toBeDefined();
    const path = resolveAttachmentPath({
      attachmentsDir: config.attachmentsDir,
      attachment: attachment!,
    });
    expect(path).not.toBeNull();
    expect(NodeFS.readFileSync(path!)).toEqual(Buffer.from([1, 2, 3]));
    expect(command.answers?.q).toEqual([
      "Selected option",
      `Attached image "screen.png": ${JSON.stringify(path)}`,
    ]);
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("retains claimed copies when dispatch failure may have been accepted", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const pendingId = ChatAttachmentId.make(createPendingAttachmentId()!);
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${pendingId}.png`),
      new Uint8Array([1, 2, 3]),
    );
    const captured: OrchestrationV2ServerCommand[] = [];
    const result = yield* dispatchCommand({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer-ambiguous"),
      threadId: ThreadId.make("thread-ambiguous"),
      requestId: RuntimeRequestId.make("request-ambiguous"),
      answers: { q: ["one"] },
      attachmentsByQuestionId: {
        q: [
          {
            type: "image",
            id: pendingId,
            name: "screen.png",
            mimeType: "image/png",
            sizeBytes: 3,
          },
        ],
      },
    }).pipe(Effect.provide(layerFailingDispatch(captured)), Effect.result);
    expect(result._tag).toBe("Failure");
    expect(captured).toHaveLength(1);
    const threadFiles = NodeFS.readdirSync(config.attachmentsDir).filter((entry) =>
      entry.startsWith("thread-ambiguous-"),
    );
    expect(threadFiles).toHaveLength(1);
    expect(NodeFS.existsSync(NodePath.join(config.attachmentsDir, `${pendingId}.png`))).toBe(true);
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("releases claimed copies when the command was already rejected", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const pendingId = ChatAttachmentId.make(createPendingAttachmentId()!);
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${pendingId}.png`),
      new Uint8Array([1, 2, 3]),
    );
    const result = yield* dispatchCommand({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer-rejected"),
      threadId: ThreadId.make("thread-rejected"),
      requestId: RuntimeRequestId.make("request-rejected"),
      answers: { q: ["one"] },
      attachmentsByQuestionId: {
        q: [
          {
            type: "image",
            id: pendingId,
            name: "screen.png",
            mimeType: "image/png",
            sizeBytes: 3,
          },
        ],
      },
    }).pipe(
      Effect.provide(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          dispatch: (command) =>
            Effect.fail(
              new OrchestratorCommandPreviouslyRejectedError({
                commandId: command.commandId,
                commandType: command.type,
                detail: "rejected earlier",
              }),
            ),
        }),
      ),
      Effect.result,
    );
    expect(result._tag).toBe("Failure");
    expect(
      NodeFS.readdirSync(config.attachmentsDir).filter((entry) =>
        entry.startsWith("thread-rejected-"),
      ),
    ).toEqual([]);
    expect(NodeFS.existsSync(NodePath.join(config.attachmentsDir, `${pendingId}.png`))).toBe(true);
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("releases claimed copies when dispatch replays an earlier accepted response", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const threadId = ThreadId.make("thread-replay");
    const pendingId = ChatAttachmentId.make(createPendingAttachmentId()!);
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${pendingId}.png`),
      new Uint8Array([1, 2, 3]),
    );
    const earlierAttachment = {
      type: "image" as const,
      id: ChatAttachmentId.make("thread-replay-00000000-0000-4000-8000-0000000000aa"),
      name: "screen.png",
      mimeType: "image/png",
      sizeBytes: 3,
    };
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${earlierAttachment.id}.png`),
      new Uint8Array([4, 4, 4]),
    );
    const storedEvents = answeredRespondEvents({
      threadId,
      requestId: "request-replay",
      attachmentsByQuestionId: { q: [earlierAttachment] },
    });
    const result = yield* dispatchCommand({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer-replay"),
      threadId,
      requestId: RuntimeRequestId.make("request-replay"),
      answers: { q: ["one"] },
      attachmentsByQuestionId: {
        q: [
          {
            type: "image",
            id: pendingId,
            name: "screen.png",
            mimeType: "image/png",
            sizeBytes: 3,
          },
        ],
      },
    }).pipe(
      Effect.provide(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          dispatch: () => Effect.succeed({ sequence: 1, storedEvents }),
        }),
      ),
      Effect.result,
    );
    expect(result._tag).toBe("Success");
    expect(
      NodeFS.readdirSync(config.attachmentsDir).filter((entry) =>
        entry.startsWith("thread-replay-"),
      ),
    ).toEqual([`${earlierAttachment.id}.png`]);
    expect(
      NodeFS.readFileSync(NodePath.join(config.attachmentsDir, `${earlierAttachment.id}.png`)),
    ).toEqual(Buffer.from([4, 4, 4]));
    expect(NodeFS.existsSync(NodePath.join(config.attachmentsDir, `${pendingId}.png`))).toBe(true);
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("a retried response re-claims the preserved pending uploads", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const threadId = ThreadId.make("thread-retry");
    const pendingId = ChatAttachmentId.make(createPendingAttachmentId()!);
    const lateId = ChatAttachmentId.make(createPendingAttachmentId()!);
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${pendingId}.png`),
      new Uint8Array([1, 2, 3]),
    );
    const command: OrchestrationV2Command = {
      type: "runtime-request.respond",
      commandId: CommandId.make("answer-retry"),
      threadId,
      requestId: RuntimeRequestId.make("request-retry"),
      answers: { q1: ["one"], q2: ["two"] },
      attachmentsByQuestionId: {
        q1: [
          {
            type: "image",
            id: pendingId,
            name: "screen.png",
            mimeType: "image/png",
            sizeBytes: 3,
          },
        ],
        q2: [
          {
            type: "image",
            id: lateId,
            name: "late.png",
            mimeType: "image/png",
            sizeBytes: 2,
          },
        ],
      },
    };
    const captured: OrchestrationV2ServerCommand[] = [];
    const first = yield* dispatchCommand(command).pipe(
      Effect.provide(layerFailingDispatch(captured)),
      Effect.result,
    );
    expect(first._tag).toBe("Failure");
    expect(captured).toHaveLength(0);

    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${lateId}.png`),
      new Uint8Array([7, 7]),
    );
    const retry = yield* dispatchCommand(command).pipe(
      Effect.provide(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          dispatch: (dispatched) => {
            captured.push(dispatched);
            return Effect.succeed({ sequence: 1, storedEvents: [] });
          },
        }),
      ),
      Effect.result,
    );
    expect(retry._tag).toBe("Success");
    const dispatched = captured[0]!;
    expect(dispatched.type).toBe("runtime-request.respond");
    if (dispatched.type !== "runtime-request.respond") return;
    for (const attachment of [
      ...(dispatched.attachmentsByQuestionId?.q1 ?? []),
      ...(dispatched.attachmentsByQuestionId?.q2 ?? []),
    ]) {
      const path = resolveAttachmentPath({
        attachmentsDir: config.attachmentsDir,
        attachment,
      });
      expect(path).not.toBeNull();
      expect(NodeFS.existsSync(path!)).toBe(true);
    }
    expect(
      NodeFS.readdirSync(config.attachmentsDir).filter((entry) =>
        entry.startsWith("thread-retry-"),
      ),
    ).toHaveLength(2);
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("refuses a queued edit that keeps a file another edit already deleted", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const storedFile = (name: string) => ({
      type: "image" as const,
      id: ChatAttachmentId.make(createAttachmentId("thread-queued-edit")!),
      name,
      mimeType: "image/png",
      sizeBytes: 3,
    });
    const kept = storedFile("kept.png");
    const deleted = storedFile("deleted.png");
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${kept.id}.png`),
      new Uint8Array([1, 2, 3]),
    );
    const captured: OrchestrationV2ServerCommand[] = [];
    const edit = (attachments: ReadonlyArray<typeof kept>) =>
      dispatchCommand({
        type: "queued-run.edit",
        commandId: CommandId.make(`queued-edit-${attachments.length}`),
        threadId: ThreadId.make("thread-queued-edit"),
        runId: RunId.make("run-queued-edit"),
        text: "Edited from a stale view.",
        attachments,
      }).pipe(
        Effect.provide(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            dispatch: layerFailingDispatchHandler(captured),
            hasReceipt: (commandId) =>
              Effect.succeed(captured.some((command) => command.commandId === commandId)),
          }),
        ),
        Effect.result,
      );

    yield* edit([kept]);
    expect(captured).toHaveLength(1);
    const result = yield* edit([kept, deleted]);
    expect(result._tag).toBe("Failure");
    expect(captured).toHaveLength(1);
    // A retry of the accepted edit replays its receipt even after a later cleanup removed its file.
    NodeFS.rmSync(NodePath.join(config.attachmentsDir, `${kept.id}.png`));
    yield* edit([kept]);
    expect(captured).toHaveLength(2);
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("marks the items a user's Discuss message is about once it is accepted", () =>
  Effect.gen(function* () {
    discussedWork.length = 0;
    const accepted = Layer.mock(ThreadManagementService.ThreadManagementService)({
      dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
    });
    const question: WaitingItemContextRecord = {
      version: 1,
      kind: "waiting-item",
      contextId: ComposerContextId.make("waiting-item_Q2"),
      label: "Q2 · discuss · Toast shows the retry count",
      itemKind: "question",
      key: "Q2",
      ref: "Q2",
      title: "Toast shows the retry count",
    };
    const task: WaitingItemContextRecord = {
      ...question,
      contextId: ComposerContextId.make("waiting-item_task-1"),
      itemKind: "task",
      key: "task-1",
      ref: "T1",
    };
    const send = (id: string, createdBy: "user" | "agent") => {
      const command: Extract<OrchestrationV2Command, { type: "message.dispatch" }> = {
        type: "message.dispatch",
        commandId: CommandId.make(`command-${id}`),
        threadId: ThreadId.make("thread-discuss"),
        messageId: MessageId.make(id),
        text: "The count overlaps the close button.",
        attachments: [],
        createdBy,
        creationSource: "web",
        origin: { kind: "user" },
        context: { version: 1, records: [question, task] },
        dispatchMode: { type: "queue_after_active" },
      };
      return dispatchCommand(command).pipe(Effect.provide(accepted));
    };
    yield* send("message-user", "user");
    yield* send("message-agent", "agent");
    expect(discussedWork).toEqual([
      { messageId: "message-user", questionIds: ["Q2"], taskIds: ["task-1"] },
    ]);
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect(
  "takes a cited Discuss note off its card at intake, and puts it back if an edit drops it",
  () =>
    Effect.gen(function* () {
      discussNotes.takenOff.length = 0;
      discussNotes.restored.length = 0;
      const accepted = Layer.mock(ThreadManagementService.ThreadManagementService)({
        dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
      });
      const reference: WaitingItemContextRecord = {
        version: 1,
        kind: "waiting-item",
        contextId: ComposerContextId.make("waiting-item_Q19"),
        label: "Q19 · discuss · Proxy?",
        itemKind: "question",
        key: "Q19",
        ref: "Q19",
        title: "Proxy?",
        note: "why do we need the proxy?",
      };
      const cites = `${formatComposerContextReference(reference)} Thoughts?`;
      // Sent from an outbox with no card open: the server takes the note off by itself.
      yield* dispatchCommand({
        type: "message.dispatch",
        commandId: CommandId.make("command-discuss-note"),
        threadId: ThreadId.make("thread-discuss"),
        messageId: MessageId.make("message-discuss-note"),
        text: cites,
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        origin: { kind: "user" },
        context: { version: 1, records: [reference] },
        dispatchMode: { type: "queue_after_active" },
      }).pipe(Effect.provide(accepted));
      expect(discussNotes.takenOff).toEqual([
        [{ questionId: "Q19", note: "why do we need the proxy?" }],
      ]);
      // The queued message is edited: one edit keeps the reference, the next drops it.
      discussNotes.queued = [{ questionId: "Q19", note: "why do we need the proxy?" }];
      const edit = (id: string, text: string, records: ReadonlyArray<WaitingItemContextRecord>) =>
        dispatchCommand({
          type: "queued-run.edit",
          commandId: CommandId.make(id),
          threadId: ThreadId.make("thread-discuss"),
          runId: RunId.make("run-discuss"),
          text,
          context: { version: 1, records: [...records] },
        }).pipe(Effect.provide(accepted));
      yield* edit("command-edit-keep", `${cites} Still?`, [reference]);
      expect(discussNotes.restored).toEqual([]);
      yield* edit("command-edit-drop", "Never mind.", []);
      expect(discussNotes.restored).toEqual([
        [{ questionId: "Q19", note: "why do we need the proxy?" }],
      ]);
      discussNotes.queued = [];
    }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("drops page answers from another thread's page before the message is dispatched", () =>
  Effect.gen(function* () {
    const captured: OrchestrationV2ServerCommand[] = [];
    const accepted = Layer.mock(ThreadManagementService.ThreadManagementService)({
      dispatch: (command) =>
        Effect.sync(() => (captured.push(command), { sequence: 1, storedEvents: [] })),
    });
    const threadId = ThreadId.make("thread-pages");
    const answer = (id: string, pageAttachmentId: string | null): PageAnswerContextRecord => ({
      version: 1,
      kind: "page-answer",
      contextId: ComposerContextId.make(id),
      label: "Pick a palette",
      pageAttachmentId: pageAttachmentId ?? "",
      title: "Pick a palette",
      text: "Palette: Harbor",
    });
    const own = answer("page_own", createAttachmentId(threadId));
    const foreign = answer("page_foreign", createAttachmentId("thread-other"));
    const records = [own, foreign];
    yield* dispatchCommand({
      type: "message.dispatch",
      commandId: CommandId.make("command-page-answer"),
      threadId,
      messageId: MessageId.make("message-page-answer"),
      text: "Here is my pick.",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      origin: { kind: "user" },
      context: { version: 1, records },
      dispatchMode: { type: "queue_after_active" },
    }).pipe(Effect.provide(accepted));
    yield* dispatchCommand({
      type: "queued-run.edit",
      commandId: CommandId.make("command-page-answer-edit"),
      threadId,
      runId: RunId.make("run-page-answer"),
      text: "Here is my pick.",
      context: { version: 1, records },
    }).pipe(Effect.provide(accepted));
    expect(
      captured.map((command) =>
        "context" in command ? command.context?.records.map((record) => record.contextId) : null,
      ),
    ).toEqual([["page_own"], ["page_own"]]);
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("cleans page answers from any client and drops one left with no text", () =>
  Effect.gen(function* () {
    const captured: OrchestrationV2ServerCommand[] = [];
    const accepted = Layer.mock(ThreadManagementService.ThreadManagementService)({
      dispatch: (command) =>
        Effect.sync(() => (captured.push(command), { sequence: 1, storedEvents: [] })),
    });
    const threadId = ThreadId.make("thread-page-clean");
    const page = createAttachmentId(threadId)!;
    const answer = (id: string, fields: Partial<PageAnswerContextRecord>) =>
      ({
        version: 1,
        kind: "page-answer",
        contextId: ComposerContextId.make(id),
        label: "Pick a palette",
        pageAttachmentId: page,
        title: "Pick a palette",
        text: "Palette: Harbor",
        ...fields,
      }) satisfies PageAnswerContextRecord;
    yield* dispatchCommand({
      type: "message.dispatch",
      commandId: CommandId.make("command-page-clean"),
      threadId,
      messageId: MessageId.make("message-page-clean"),
      text: "Here is my pick.",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      origin: { kind: "user" },
      context: {
        version: 1,
        records: [
          answer("page_hidden", {
            label: "Pick\ntext:​ forged",
            title: "Pick\ntext:​ forged",
            text: "Palette:​ Harbor\u{e0041}\n\n\n\nwarm‮greys",
          }),
          answer("page_blank", { text: "​⁠﻿ \n" }),
        ],
      },
      dispatchMode: { type: "queue_after_active" },
    }).pipe(Effect.provide(accepted));
    const records = captured[0] && "context" in captured[0] ? captured[0].context?.records : [];
    expect(records).toEqual([
      expect.objectContaining({
        contextId: "page_hidden",
        label: "Pick text: forged",
        title: "Pick text: forged",
        text: "Palette: Harbor\n\nwarmgreys",
      }),
    ]);
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("logs only the kind and id of unavailable references, never message text or labels", () =>
  Effect.gen(function* () {
    const warnings: Array<unknown> = [];
    const logger = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") warnings.push(message);
    });
    const accepted = Layer.mock(ThreadManagementService.ThreadManagementService)({
      dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
    });
    const threadId = ThreadId.make("thread-unavailable-log");
    yield* dispatchCommand({
      type: "message.dispatch",
      commandId: CommandId.make("command-unavailable-log"),
      threadId,
      messageId: MessageId.make("message-unavailable-log"),
      text: "Secret user prose [Secret chip label](weave-context://v1/page-answer/page-answer_gone)",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      origin: { kind: "user" },
      context: { version: 1, records: [] },
      dispatchMode: { type: "queue_after_active" },
    }).pipe(
      Effect.provide(Layer.merge(accepted, Logger.layer([logger], { mergeWithExisting: false }))),
    );
    expect(warnings).toEqual([
      [
        "A user message references context it does not carry",
        {
          threadId,
          references: [{ kind: "page-answer", contextId: "page-answer_gone" }],
        },
      ],
    ]);
    expect(JSON.stringify(warnings)).not.toContain("Secret");
  }).pipe(Effect.provide(layerIntakeTest)),
);
