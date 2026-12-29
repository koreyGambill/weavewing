import * as Stream from "effect/Stream";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as DateTime from "effect/DateTime";
import {
  EventId,
  MessageId,
  RunId,
  ThreadId,
  ProviderInstanceId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2Run,
} from "@weave/contracts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ChatAttachmentId, ScheduledTaskUpsertInput } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { createAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EventTriggers from "./EventTriggers.ts";
import { EVENT_WAKE_BACKSTOP_MS } from "./Schedule.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const input = {
  commandId: "wake-test",
  title: "Resume work",
  prompt: "Continue the authorized work.",
  enabled: true,
  projectId: "project:test",
  threadId: "thread:main",
  threadMode: "continue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
};
const decode = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);
const fixture = Effect.gen(function* () {
  // A PubSub, like the real stream: the idle check-in listener and the event reactor both subscribe.
  const events = yield* PubSub.unbounded<OrchestrationV2StoredEvent>({ replay: 256 });
  const sequence = yield* Ref.make(0);
  const publish = (event: OrchestrationV2DomainEvent) =>
    Ref.updateAndGet(sequence, (n) => n + 1).pipe(
      Effect.flatMap((n) => PubSub.publish(events, { sequence: n, commandId: null, event })),
    );
  const tick = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const sends = yield* Ref.make<ThreadManagementService.ThreadManagementSendInput[]>([]);
  const landed = yield* Ref.make(false);
  const sendFails = yield* Ref.make(false);
  const inUse = yield* Ref.make<ReadonlyArray<string>>([]);
  const outcomeReads = yield* Ref.make(0);
  const scheduler: Scheduler.Scheduler["Service"] = {
    register: <E, R>(name: string, run: Effect.Effect<void, E, R>) =>
      Effect.gen(function* () {
        const context = yield* Effect.context<R>();
        if (name === "scheduled-tasks")
          yield* Ref.set(tick, run.pipe(Effect.provideContext(context), Effect.orDie));
      }),
  };
  const dependencies = Layer.mergeAll(
    NodeCrypto.layer,
    ManagedPolicy.layerTest(),
    ServerSettings.layerTest(),
    Layer.succeed(Scheduler.Scheduler, scheduler),
    Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getRemovableAttachmentIds: (_threadId, ids) =>
        Ref.get(inUse).pipe(Effect.map((used) => ids.filter((id) => !used.includes(id)))),
      streamDomainEvents: Stream.fromPubSub(events).pipe(Stream.map((stored) => stored.event)),
      streamDomainEventsFrom: ({ eventType, afterSequence }) =>
        Stream.fromPubSub(events).pipe(
          Stream.filter(
            (stored) => stored.sequence > afterSequence && stored.event.type === eventType,
          ),
        ),
      latestDomainEventSequence: Ref.get(sequence),
      getThreadShell: () =>
        Effect.succeed({
          projectId: "project:test",
          archivedAt: null,
          deletedAt: null,
        } as never),
      getThreadRecords: () => Effect.succeed({ runs: [], messages: [] } as never),
      getProjectThreadRecords: () =>
        Ref.update(outcomeReads, (n) => n + 1).pipe(Effect.as({ runs: [] } as never)),
      sendToThread: (message) =>
        Ref.get(sendFails).pipe(
          Effect.flatMap((fails) =>
            fails
              ? Effect.fail(new Error("provider unavailable") as never)
              : Ref.update(sends, (all) => [...all, message]).pipe(Effect.as({} as never)),
          ),
        ),
    }),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: () => Effect.succeed(false),
    }),
    Layer.mock(SecretRequests.SecretRequests)({}),
    Layer.mock(GitVcsDriver.GitVcsDriver)({
      execute: (request) =>
        // `missing` never resolves, nor does `main` in `/trunk`; `deleted` resolves when a wake is
        // set and is gone when checked.
        request.args.includes("missing^{commit}") ||
        (request.cwd === "/trunk" && request.args.includes("refs/heads/main^{commit}"))
          ? Effect.fail(new Error("fatal: Needed a single revision") as never)
          : request.args[0] === "merge-base" && request.args.includes("deleted")
            ? Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(128),
                stdout: "",
                stderr: "fatal: Not a valid object name deleted",
                stdoutTruncated: false,
                stderrTruncated: false,
              })
            : Ref.get(landed).pipe(
                Effect.map((isLanded) => ({
                  exitCode: ChildProcessSpawner.ExitCode(
                    request.args[0] === "rev-parse" || isLanded ? 0 : 1,
                  ),
                  stdout: "0123456789abcdef0123456789abcdef01234567\n",
                  stderr: "",
                  stdoutTruncated: false,
                  stderrTruncated: false,
                })),
              ),
    }),
  );
  return {
    tick: Ref.get(tick).pipe(Effect.flatten),
    sends,
    publish,
    landed,
    sendFails,
    inUse,
    outcomeReads,
    layer: ScheduledTaskService.layer.pipe(Layer.provide(dependencies)),
  };
});

it.effect.each([
  { type: "thread_finished", threadId: "thread:child" },
  { type: "task_finished", task: "step 3" },
  { type: "git_landed", repoPath: "/repo", ref: "feature" },
] as const)("wakes once for $type, persists across restart, and can be cancelled", (wakeWhen) =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const sql = yield* SqlClient.SqlClient;
    const created = yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const created = yield* service.upsert(
        yield* decode({ ...input, schedule: { type: "interval", everyMs: 60_000, wakeWhen } }),
      );
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(0);
      return created;
    }).pipe(Effect.provide(f.layer));
    if (wakeWhen.type === "thread_finished") {
      yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES ('child-run', 'thread:child', 1, 'codex', 'completed', '2026-01-01T00:00:00Z', '{"checkpointPending":true}')`;
      yield* Effect.gen(function* () {
        yield* TestClock.adjust("1 minute");
        yield* f.tick;
        expect(yield* Ref.get(f.sends)).toHaveLength(0);
      }).pipe(Effect.provide(f.layer));
      yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json = '{}' WHERE run_id = 'child-run'`;
    } else if (wakeWhen.type === "task_finished") {
      yield* sql`INSERT INTO orchestration_v2_projection_subagents (subagent_id, thread_id, parent_node_id, provider, origin, status, updated_at, payload_json)
      VALUES ('task-3', 'thread:main', 'root', 'codex', 'app_owned', 'completed', '2026-01-01T00:00:00Z', '{"title":"step 3"}')`;
    } else yield* Ref.set(f.landed, true);
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.setEnabled({ id: created.task.id, enabled: false });
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(0);
      yield* service.setEnabled({ id: created.task.id, enabled: true });
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      const sent = yield* Ref.get(f.sends);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.origin).toMatchObject({ kind: "wake" });
      // The wake lands in the user's own conversation, so it carries no automation preface.
      expect(sent[0]?.text).toBe(input.prompt);
      expect((yield* service.list()).tasks[0]?.enabled).toBe(false);
      yield* TestClock.adjust("2 minutes");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(1);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  { type: "once", runAt: "1970-01-01T00:01:00Z" },
  {
    type: "interval",
    everyMs: 60_000,
    wakeWhen: { type: "task_finished", task: "step 3" },
  },
] as const)("deletes a $type wake once it fires and marks it a wake until then", (schedule) =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_subagents (subagent_id, thread_id, parent_node_id, provider, origin, status, updated_at, payload_json)
      VALUES ('task-3', 'thread:main', 'root', 'codex', 'app_owned', 'completed', '2026-01-01T00:00:00Z', '{"title":"step 3"}')`;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(yield* decode({ ...input, schedule }), { wake: true });
      expect(task.wake).toBe(true);
      const summaries = yield* service.subscribeSummaries().pipe(Stream.runHead);
      expect(Option.getOrThrow(summaries).tasks).toEqual([
        expect.objectContaining({ id: task.id, wake: true }),
      ]);
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      const sent = yield* Ref.get(f.sends);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.origin).toEqual({
        kind: "wake",
        detail: schedule.type === "once" ? input.title : "delegated task “step 3” finished",
      });
      expect((yield* service.list()).tasks).toEqual([]);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const scheduledMessage = {
  text: "  Check the deploy, then [notes.txt](weave-context://v1/file/ctx_1).",
  attachments: [
    { type: "file", id: "att_2", name: "notes.txt", mimeType: "text/plain", sizeBytes: 12 },
  ],
  context: {
    version: 1,
    records: [
      {
        version: 1,
        contextId: "ctx_1",
        label: "notes.txt",
        kind: "file",
        attachmentId: "att_2",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 12,
      },
    ],
  },
} as const;
const sendLater = { type: "once", runAt: "1970-01-01T00:05:00Z" } as const;

it.effect("sends a scheduled message once, as the user's own message, after a restart", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decode({ ...input, schedule: sendLater, message: scheduledMessage }),
      );
      // Clients before scheduled messages list and cancel it as a wake.
      expect(task).toMatchObject({ wake: true, title: "Scheduled message" });
      const summaries = Option.getOrThrow(yield* service.subscribeSummaries().pipe(Stream.runHead));
      expect(summaries.tasks).toEqual([
        expect.objectContaining({
          wake: true,
          message: {
            preview: "Check the deploy, then [notes.txt](weave-context://v1/file/ctx_1).",
            attachmentCount: 1,
          },
        }),
      ]);
    }).pipe(Effect.provide(f.layer));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* TestClock.adjust("4 minutes");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(0);
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      const sent = yield* Ref.get(f.sends);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        origin: { kind: "user" },
        mode: "queue",
        text: scheduledMessage.text,
        attachments: scheduledMessage.attachments,
        context: scheduledMessage.context,
      });
      // Not an automation's message, so it links to no task.
      expect(sent[0]?.scheduledTaskId).toBeUndefined();
      expect((yield* service.list()).tasks).toEqual([]);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("hands a scheduled message back on delete, sends it now, and refuses edits", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const schedule = (commandId: string) =>
        Effect.flatMap(
          decode({ ...input, commandId, schedule: sendLater, message: scheduledMessage }),
          (decoded) => service.upsert(decoded),
        );
      const first = yield* schedule("message-1");
      const returned = yield* service.delete({ id: first.task.id });
      expect(returned.message).toEqual(scheduledMessage);
      expect((yield* service.list()).tasks).toEqual([]);

      const second = yield* schedule("message-2");
      const edit = yield* decode({ ...input, id: second.task.id, schedule: sendLater }).pipe(
        Effect.flatMap((decoded) => service.upsert(decoded)),
        Effect.flip,
      );
      expect(edit.message).toContain("scheduled message");
      const editWithMessage = yield* decode({
        ...input,
        id: second.task.id,
        schedule: sendLater,
        message: scheduledMessage,
      }).pipe(
        Effect.flatMap((decoded) => service.upsert(decoded)),
        Effect.flip,
      );
      expect(editWithMessage.message).toContain("scheduled message");
      const byAgent = yield* decode({
        ...input,
        commandId: "agent-message",
        schedule: sendLater,
        createdBy: "agent",
        creationSource: "mcp",
        message: scheduledMessage,
      }).pipe(
        Effect.flatMap((decoded) => service.upsert(decoded)),
        Effect.flip,
      );
      expect(byAgent.message).toContain("Only the user");
      const foreignAttachmentId = createAttachmentId("thread:other", ".txt")!;
      const foreignFile = yield* decode({
        ...input,
        commandId: "foreign-file",
        schedule: sendLater,
        message: {
          text: "Read another thread's file",
          attachments: [
            {
              type: "file",
              id: ChatAttachmentId.make(foreignAttachmentId),
              name: "secret.txt",
              mimeType: "text/plain",
              sizeBytes: 6,
            },
          ],
        },
      }).pipe(
        Effect.flatMap((decoded) => service.upsert(decoded)),
        Effect.flip,
      );
      expect(foreignFile.message).toContain("belong to its thread");
      expect(
        yield* decode({
          ...input,
          commandId: "empty",
          schedule: sendLater,
          message: { text: " ", attachments: [] },
        }).pipe(
          Effect.flatMap((decoded) => service.upsert(decoded)),
          Effect.flip,
          Effect.map((error) => error.message),
        ),
      ).toBe("A scheduled message needs text or a file.");
      yield* service.runNow({ id: second.task.id });
      expect(yield* Ref.get(f.sends)).toEqual([
        expect.objectContaining({ origin: { kind: "user" }, text: scheduledMessage.text }),
      ]);
      expect((yield* service.list()).tasks).toEqual([]);
      const agentRun = yield* schedule("message-3").pipe(
        Effect.flatMap(({ task }) => service.runNow({ id: task.id }, { byAgent: true })),
        Effect.flip,
      );
      expect(agentRun.message).toContain("wake");
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("takes a message for a time under a minute ahead, but no wake and no past time", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* TestClock.adjust("10 minutes");
      const at = (runAt: string, message?: typeof scheduledMessage) =>
        decode({
          ...input,
          commandId: `at-${runAt}-${message !== undefined}`,
          schedule: { type: "once", runAt },
          ...(message === undefined ? {} : { message }),
        }).pipe(
          Effect.flatMap((decoded) =>
            service.upsert(decoded, message === undefined ? { wake: true } : {}),
          ),
        );
      // One minute, minus the way here.
      yield* at("1970-01-01T00:10:59Z", scheduledMessage);
      const past = yield* at("1970-01-01T00:09:59Z", scheduledMessage).pipe(Effect.flip);
      expect(past.message).toContain("has passed");
      const wake = yield* at("1970-01-01T00:10:59Z").pipe(Effect.flip);
      expect(wake.message).toContain("at least a minute");
      yield* TestClock.adjust("59 seconds");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(1);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "keeps a failed scheduled message visible until retried and releases claimed files on delete",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
      const stageClaimed = (name: string) =>
        Effect.gen(function* () {
          const attachment = {
            type: "file" as const,
            id: ChatAttachmentId.make(createAttachmentId(input.threadId, ".txt")!),
            name,
            mimeType: "text/plain",
            sizeBytes: 5,
          };
          const filePath = resolveAttachmentPath({
            attachmentsDir: config.attachmentsDir,
            attachment,
          })!;
          yield* fs.writeFileString(filePath, "hello");
          yield* fs.writeFileString(`${filePath}.txt`, "hello");
          return { attachment, filePath };
        });
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const failedFile = yield* stageClaimed("retry.txt");
        yield* Ref.set(f.sendFails, true);
        const { task: failing } = yield* service.upsert(
          yield* decode({
            ...input,
            commandId: "failed-send",
            schedule: sendLater,
            message: { text: "Try later", attachments: [failedFile.attachment] },
          }),
        );
        yield* TestClock.adjust("5 minutes");
        yield* f.tick;
        const summaries = Option.getOrThrow(
          yield* service.subscribeSummaries().pipe(Stream.runHead),
        );
        expect(summaries.tasks).toEqual([
          expect.objectContaining({
            id: failing.id,
            nextRunAt: null,
            wakeError: expect.any(String),
            message: { preview: "Try later", attachmentCount: 1 },
          }),
        ]);
        expect(yield* fs.exists(failedFile.filePath)).toBe(true);

        yield* Ref.set(f.sendFails, false);
        yield* service.runNow({ id: failing.id });
        expect(yield* Ref.get(f.sends)).toHaveLength(1);
        expect((yield* service.list()).tasks).toEqual([]);
        expect(yield* fs.exists(failedFile.filePath)).toBe(true);

        const cancelledFile = yield* stageClaimed("cancel.txt");
        const { task: cancelled } = yield* service.upsert(
          yield* decode({
            ...input,
            commandId: "cancel-me",
            schedule: { type: "once", runAt: "1970-01-01T00:15:00Z" },
            message: { text: "Cancel me", attachments: [cancelledFile.attachment] },
          }),
        );
        yield* service.delete({ id: cancelled.id });
        expect(yield* fs.exists(cancelledFile.filePath)).toBe(false);
        expect(yield* fs.exists(`${cancelledFile.filePath}.txt`)).toBe(false);

        const threadDeletedFile = yield* stageClaimed("thread-delete.txt");
        const sharedFile = yield* stageClaimed("shown-elsewhere.txt");
        yield* service.upsert(
          yield* decode({
            ...input,
            commandId: "thread-delete",
            schedule: { type: "once", runAt: "1970-01-01T00:15:00Z" },
            message: {
              text: "Gone with thread",
              attachments: [threadDeletedFile.attachment, sharedFile.attachment],
            },
          }),
        );
        yield* Ref.set(f.inUse, [sharedFile.attachment.id]);
        yield* service.deleteForThread(ThreadId.make(input.threadId));
        expect(yield* fs.exists(threadDeletedFile.filePath)).toBe(false);
        expect(yield* fs.exists(`${threadDeletedFile.filePath}.txt`)).toBe(false);
        expect(yield* fs.exists(sharedFile.filePath)).toBe(true);
      }).pipe(Effect.provide(f.layer));
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          SqlitePersistence.layerMemory,
          ServerConfig.layerTest(process.cwd(), { prefix: "weave-scheduled-msg-" }).pipe(
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      ),
    ),
);

it.effect("keeps a wake a single run in its thread and lets no client make or reshape one", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const once = { type: "once", runAt: "1970-01-01T00:05:00Z" } as const;
      const { task } = yield* service.upsert(yield* decode({ ...input, schedule: once }), {
        wake: true,
      });
      const refused = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        );
      const save = (fields: Record<string, unknown>, options?: { readonly wake: boolean }) =>
        Effect.flatMap(decode({ ...input, schedule: once, id: task.id, ...fields }), (decoded) =>
          service.upsert(decoded, options),
        );
      // A client save carries no wake flag, so it cannot reach a wake's row.
      expect(yield* refused(save({ title: "Renamed" }))).toContain("Cancel it");
      expect(
        yield* refused(save({ schedule: { type: "interval", everyMs: 60_000 } }, { wake: true })),
      ).toContain("runs once");
      expect(
        yield* refused(save({ threadId: null, threadMode: "new_thread" }, { wake: true })),
      ).toContain("runs once");
      expect(yield* refused(save({ enabled: false }, { wake: true }))).toContain("runs once");
      expect(yield* refused(save({ grant: { maxRunsPerHour: 1 } }, { wake: true }))).toContain(
        "runs once",
      );
      expect(yield* refused(service.setEnabled({ id: task.id, enabled: false }))).toContain(
        "cannot be paused",
      );
      expect(yield* refused(service.runNow({ id: task.id }))).toContain("cancel_wake");
      expect(
        yield* refused(
          Effect.flatMap(
            decode({ ...input, commandId: "unbound-wake", threadId: null, schedule: once }),
            (decoded) => service.upsert(decoded, { wake: true }),
          ),
        ),
      ).toContain("runs once");
      expect((yield* service.list()).tasks).toEqual([
        expect.objectContaining({
          id: task.id,
          wake: true,
          enabled: true,
          nextRunAt: "1970-01-01T00:05:00.000Z",
        }),
      ]);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("keeps a wake that failed to fire, with its error, and follows only kept runs", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const at = (minutes: number) => ({
        type: "once" as const,
        runAt: `1970-01-01T00:0${minutes}:00Z`,
      });
      yield* Ref.set(f.sendFails, true);
      const { task: failing } = yield* service.upsert(
        yield* decode({ ...input, commandId: "failing", schedule: at(1) }),
        { wake: true },
      );
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      const [kept] = (yield* service.list()).tasks;
      expect(kept).toMatchObject({ id: failing.id, lastRunStatus: "failed", nextRunAt: null });
      const summaries = Option.getOrThrow(yield* service.subscribeSummaries().pipe(Stream.runHead));
      expect(summaries.tasks).toEqual([
        expect.objectContaining({ id: failing.id, wakeError: expect.any(String) }),
      ]);

      yield* Ref.set(f.sendFails, false);
      yield* service.upsert(yield* decode({ ...input, commandId: "firing", schedule: at(3) }), {
        wake: true,
      });
      yield* TestClock.adjust("2 minutes");
      yield* f.tick;
      yield* TestClock.adjust("1 second");
      expect((yield* service.list()).tasks.map((task) => task.id)).toEqual([failing.id]);
      expect(yield* Ref.get(f.outcomeReads)).toBe(0);

      // An automation's run is followed to its outcome, so the probe above can see one.
      yield* service.upsert(yield* decode({ ...input, commandId: "rule", schedule: at(5) }));
      yield* TestClock.adjust("2 minutes");
      yield* f.tick;
      yield* TestClock.adjust("1 second");
      expect(yield* Ref.get(f.outcomeReads)).toBeGreaterThan(0);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("stops a conditional wake whose send failed and shows its error", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const wakeWhen = { type: "git_landed", repoPath: "/repo", ref: "feature" } as const;
      const { task } = yield* service.upsert(
        yield* decode({ ...input, schedule: { type: "interval", everyMs: 60_000, wakeWhen } }),
        { wake: true },
      );
      yield* Ref.set(f.landed, true);
      yield* Ref.set(f.sendFails, true);
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      const failed = { id: task.id, lastRunStatus: "failed", nextRunAt: null, runCount: 1 };
      expect((yield* service.list()).tasks).toEqual([expect.objectContaining(failed)]);
      yield* TestClock.adjust("5 minutes");
      yield* f.tick;
      expect((yield* service.list()).tasks).toEqual([expect.objectContaining(failed)]);
      const summaries = Option.getOrThrow(yield* service.subscribeSummaries().pipe(Stream.runHead));
      expect(summaries.tasks).toEqual([
        expect.objectContaining({ id: task.id, nextRunAt: null, wakeError: expect.any(String) }),
      ]);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  { wakeWhen: { type: "thread_finished", threadId: "thread:child" }, kind: "run" },
  { wakeWhen: { type: "task_finished", task: "step 3" }, kind: "subagent" },
] as const)(
  "keeps a failed $wakeWhen.type wake spent through its event and a restart",
  ({ wakeWhen, kind }) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      const occurredAt = yield* DateTime.now;
      const event = (kind === "run"
        ? {
            id: EventId.make("child-run:completed"),
            type: "run.updated",
            threadId: ThreadId.make("thread:child"),
            occurredAt,
            payload: { threadId: ThreadId.make("thread:child"), status: "completed" },
          }
        : {
            id: EventId.make("task-3:completed"),
            type: "subagent.updated",
            threadId: ThreadId.make(input.threadId),
            occurredAt,
            payload: { threadId: ThreadId.make(input.threadId), status: "completed" },
          }) as unknown as OrchestrationV2DomainEvent;
      if (kind === "run") {
        yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('child-run', 'thread:child', 1, 'codex', 'completed', '1970-01-01T00:00:00Z', '{}')`;
      } else {
        yield* sql`INSERT INTO orchestration_v2_projection_subagents (subagent_id, thread_id, parent_node_id, provider, origin, status, updated_at, payload_json)
        VALUES ('task-3', 'thread:main', 'root', 'codex', 'app_owned', 'completed', '1970-01-01T00:00:00Z', '{"title":"step 3"}')`;
      }
      const spent = { lastRunStatus: "failed", nextRunAt: null };
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert(
          yield* decode({ ...input, schedule: { type: "interval", everyMs: 60_000, wakeWhen } }),
          { wake: true },
        );
        yield* Ref.set(f.sendFails, true);
        yield* TestClock.adjust("1 minute");
        yield* f.tick;
        expect((yield* service.list()).tasks).toEqual([expect.objectContaining(spent)]);
        yield* EventTriggers.dueWakesForEvent(event, yield* DateTime.now);
        expect((yield* service.list()).tasks).toEqual([expect.objectContaining(spent)]);
      }).pipe(Effect.provide(f.layer));
      // A restart checks thread and task wakes once, but not one that is spent.
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        expect((yield* service.list()).tasks).toEqual([expect.objectContaining(spent)]);
      }).pipe(Effect.provide(f.layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  { status: "completed", title: "Price list", detail: "thread “Price list” finished" },
  { status: "failed", title: "Price list", detail: "thread “Price list” ended (failed)" },
  {
    status: "completed",
    title: "x".repeat(500),
    detail: `thread “${"x".repeat(119)}…” finished`,
  },
])("names the thread a wake waited for: $detail", ({ status, title, detail }) =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
      VALUES ('thread:child', 'project', ${title}, 'codex', 'full-access', 'default', '1970-01-01T00:00:00Z', '1970-01-01T00:00:00Z', '{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES ('child-run', 'thread:child', 1, 'codex', ${status}, '1970-01-01T00:00:00Z', '{}')`;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(
        yield* decode({
          ...input,
          schedule: {
            type: "interval",
            everyMs: 60_000,
            wakeWhen: { type: "thread_finished", threadId: "thread:child" },
          },
        }),
        { wake: true },
      );
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      expect((yield* Ref.get(f.sends))[0]?.origin).toEqual({
        kind: "wake",
        detail,
        awaitedThreadId: "thread:child",
      });
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("arms a spent wake set again on a new condition, without its old error", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES ('child-run', 'thread:child', 1, 'codex', 'completed', '1970-01-01T00:00:00Z', '{}')`;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const wake = (threadId: string) =>
        Effect.flatMap(
          decode({
            ...input,
            schedule: {
              type: "interval",
              everyMs: 60_000,
              wakeWhen: { type: "thread_finished", threadId },
            },
          }),
          (decoded) => service.upsert(decoded, { wake: true }),
        );
      yield* Ref.set(f.sendFails, true);
      const { task } = yield* wake("thread:child");
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      expect((yield* service.list()).tasks).toEqual([
        expect.objectContaining({ lastRunStatus: "failed", nextRunAt: null }),
      ]);
      yield* wake("thread:other");
      const summaries = Option.getOrThrow(yield* service.subscribeSummaries().pipe(Stream.runHead));
      expect(summaries.tasks).toEqual([expect.objectContaining({ id: task.id })]);
      expect(summaries.tasks[0]?.wakeError).toBeUndefined();
      const armed = yield* EventTriggers.dueWakesForEvent(
        {
          id: EventId.make("other-run:completed"),
          type: "run.updated",
          threadId: ThreadId.make("thread:other"),
          occurredAt: yield* DateTime.now,
          payload: { threadId: ThreadId.make("thread:other"), status: "completed" },
        } as unknown as OrchestrationV2DomainEvent,
        yield* DateTime.now,
      );
      expect(armed).toEqual([{ task_id: task.id }]);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("holds a wake's one-minute floor when its event comes early", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const sql = yield* SqlClient.SqlClient;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(
        yield* decode({
          ...input,
          schedule: {
            type: "interval",
            everyMs: 60_000,
            wakeWhen: { type: "thread_finished", threadId: "thread:child" },
          },
        }),
        { wake: true },
      );
      yield* TestClock.adjust("10 seconds");
      yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('child-run', 'thread:child', 1, 'codex', 'completed', '1970-01-01T00:00:00Z', '{}')`;
      yield* EventTriggers.dueWakesForEvent(
        {
          id: EventId.make("child-run:completed"),
          type: "run.updated",
          threadId: ThreadId.make("thread:child"),
          occurredAt: yield* DateTime.now,
          payload: { threadId: ThreadId.make("thread:child"), status: "completed" },
        } as unknown as OrchestrationV2DomainEvent,
        yield* DateTime.now,
      );
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(0);
      yield* TestClock.adjust("51 seconds");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(1);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("leaves a wake that is mid-run alone when its event comes", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const sql = yield* SqlClient.SqlClient;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decode({
          ...input,
          schedule: {
            type: "interval",
            everyMs: 60_000,
            wakeWhen: { type: "thread_finished", threadId: "thread:child" },
          },
        }),
        { wake: true },
      );
      yield* sql`UPDATE scheduled_tasks SET last_run_status = 'running' WHERE task_id = ${task.id}`;
      const before = (yield* service.list()).tasks;
      const armed = yield* EventTriggers.dueWakesForEvent(
        {
          id: EventId.make("child-run:completed"),
          type: "run.updated",
          threadId: ThreadId.make("thread:child"),
          occurredAt: yield* DateTime.now,
          payload: { threadId: ThreadId.make("thread:child"), status: "completed" },
        } as unknown as OrchestrationV2DomainEvent,
        yield* DateTime.now,
      );
      expect(armed).toEqual([]);
      expect((yield* service.list()).tasks).toEqual(before);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "fails a wake whose condition cannot be checked, and refuses a main that does not resolve",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const wake = (main: string) =>
          Effect.flatMap(
            decode({
              ...input,
              commandId: `waits-on-${main}`,
              schedule: {
                type: "interval",
                everyMs: 60_000,
                wakeWhen: { type: "git_landed", repoPath: "/repo", ref: "feature", main },
              },
            }),
            (decoded) => service.upsert(decoded, { wake: true }),
          );
        const missing = yield* wake("missing").pipe(Effect.flip);
        expect(missing.message).toContain("Could not resolve wake condition");
        const { task } = yield* wake("deleted");
        yield* TestClock.adjust("1 minute");
        yield* f.tick;
        const failed = { id: task.id, lastRunStatus: "failed", nextRunAt: null };
        expect((yield* service.list()).tasks).toEqual([expect.objectContaining(failed)]);
        const summaries = Option.getOrThrow(
          yield* service.subscribeSummaries().pipe(Stream.runHead),
        );
        expect(summaries.tasks[0]?.wakeError).toContain("Could not check the wake condition");
        yield* TestClock.adjust("5 minutes");
        yield* f.tick;
        expect((yield* service.list()).tasks).toEqual([expect.objectContaining(failed)]);
      }).pipe(Effect.provide(f.layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("refuses a git wake with no main in a repository that has no main branch", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const refused = yield* service
        .upsert(
          yield* decode({
            ...input,
            schedule: {
              type: "interval",
              everyMs: 60_000,
              wakeWhen: { type: "git_landed", repoPath: "/trunk", ref: "feature" },
            },
          }),
          { wake: true },
        )
        .pipe(Effect.flip);
      expect(refused.message).toContain("Could not resolve wake condition");
      expect((yield* service.list()).tasks).toEqual([]);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("refuses any wake condition that waits for its own thread to finish", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const refused = yield* service
        .upsert(
          yield* decode({
            ...input,
            schedule: {
              type: "interval",
              everyMs: 60_000,
              wakeWhen: { type: "thread_finished", threadId: input.threadId },
            },
          }),
        )
        .pipe(Effect.flip);
      expect(refused.message).toContain("its own thread");
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("keeps a wake that a restart interrupted failed after boot", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const sql = yield* SqlClient.SqlClient;
    const wakeWhen = { type: "task_finished", task: "step 3" } as const;
    const id = yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decode({ ...input, schedule: { type: "interval", everyMs: 60_000, wakeWhen } }),
        { wake: true },
      );
      return task.id;
    }).pipe(Effect.provide(f.layer));
    yield* sql`UPDATE scheduled_tasks SET last_run_status = 'running', last_run_at = '1970-01-01T00:00:00.000Z' WHERE task_id = ${id}`;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      expect((yield* service.list()).tasks).toEqual([
        expect.objectContaining({ id, lastRunStatus: "failed", nextRunAt: null }),
      ]);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "gives a wake on a condition already met a minute's lead, and none on its own thread",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES ('child-run', 'thread:child', 1, 'codex', 'completed', '1970-01-01T00:00:00Z', '{}')`;
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const wake = (threadId: string) =>
          Effect.flatMap(
            decode({
              ...input,
              commandId: `waits-on-${threadId}`,
              schedule: {
                type: "interval",
                everyMs: 60_000,
                wakeWhen: { type: "thread_finished", threadId },
              },
            }),
            (decoded) => service.upsert(decoded, { wake: true }),
          );
        const ownThread = yield* wake(input.threadId).pipe(Effect.flip);
        expect(ownThread.message).toContain("its own thread");
        yield* wake("thread:child");
        yield* f.tick;
        yield* TestClock.adjust("59 seconds");
        yield* f.tick;
        expect(yield* Ref.get(f.sends)).toHaveLength(0);
        yield* TestClock.adjust("1 second");
        yield* f.tick;
        expect(yield* Ref.get(f.sends)).toHaveLength(1);
      }).pipe(Effect.provide(f.layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("refuses a wake under a minute away and a thread's twenty-first pending wake", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const wake = (commandId: string, runAt: string) =>
        Effect.flatMap(
          decode({ ...input, commandId, schedule: { type: "once", runAt } }),
          (decoded) => service.upsert(decoded, { wake: true }),
        );
      const refusal = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        );
      expect(yield* refusal(wake("soon", "1970-01-01T00:00:30Z"))).toContain("a minute away");
      const ids = yield* Effect.forEach(
        Array.from({ length: 20 }, (_, n) => n),
        (n) => wake(`pending-${n}`, "1970-01-01T00:05:00Z").pipe(Effect.map(({ task }) => task.id)),
      );
      expect(yield* refusal(wake("one-more", "1970-01-01T00:05:00Z"))).toContain(
        "20 pending wakes",
      );
      yield* service.delete({ id: ids[0]! });
      yield* wake("one-more", "1970-01-01T00:05:00Z");
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("holds the one-minute floor when a replayed wake moves its time", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const wake = (runAt: string) =>
        Effect.flatMap(
          decode({ ...input, commandId: "replayed", schedule: { type: "once", runAt } }),
          (decoded) => service.upsert(decoded, { wake: true }),
        );
      yield* wake("1970-01-01T00:05:00Z");
      const refused = yield* wake("1970-01-01T00:00:30Z").pipe(Effect.flip);
      expect(refused.message).toContain("a minute away");
      expect((yield* service.list()).tasks).toEqual([
        expect.objectContaining({ nextRunAt: "1970-01-01T00:05:00.000Z" }),
      ]);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("lets only one of two wakes set at once take a thread's last place", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const wake = (commandId: string) =>
        Effect.flatMap(
          decode({
            ...input,
            commandId,
            schedule: { type: "once", runAt: "1970-01-01T00:05:00Z" },
          }),
          (decoded) => service.upsert(decoded, { wake: true }),
        );
      yield* Effect.forEach(
        Array.from({ length: 19 }, (_, n) => n),
        (n) => wake(`held-${n}`),
      );
      const results = yield* Effect.forEach(
        ["racer-a", "racer-b"],
        (commandId) => Effect.result(wake(commandId)),
        { concurrency: "unbounded" },
      );
      expect(results.filter(Result.isSuccess)).toHaveLength(1);
      expect((yield* service.list()).tasks).toHaveLength(20);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("counts a replay that re-arms a spent wake under the cap, but not an identical one", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const wake = (commandId: string, runAt: string) =>
        Effect.flatMap(
          decode({ ...input, commandId, schedule: { type: "once", runAt } }),
          (decoded) => service.upsert(decoded, { wake: true }),
        );
      yield* Ref.set(f.sendFails, true);
      yield* wake("spent", "1970-01-01T00:01:00Z");
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      yield* Effect.forEach(
        Array.from({ length: 20 }, (_, n) => n),
        (n) => wake(`held-${n}`, "1970-01-01T00:10:00Z"),
      );
      const rearmed = yield* wake("spent", "1970-01-01T00:20:00Z").pipe(Effect.flip);
      expect(rearmed.message).toContain("20 pending wakes");
      yield* wake("held-0", "1970-01-01T00:10:00Z");
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each(["user", "agent"] as const)(
  "keeps a fired one-time automation that is not a wake, written by the %s",
  (createdBy) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert(
          yield* decode({
            ...input,
            createdBy,
            schedule: { type: "once", runAt: "1970-01-01T00:01:00Z" },
          }),
        );
        yield* TestClock.adjust("1 minute");
        yield* f.tick;
        const sent = yield* Ref.get(f.sends);
        expect(sent).toHaveLength(1);
        expect(sent[0]?.origin).toEqual({
          kind: "scheduled-task",
          title: input.title,
          ...(createdBy === "agent" ? { writtenBy: "agent" } : {}),
        });
        expect((yield* service.list()).tasks).toEqual([
          expect.objectContaining({ nextRunAt: null, lastRunStatus: "succeeded" }),
        ]);
      }).pipe(Effect.provide(f.layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([false, true])("check-ins skip unchanged state unless alwaysRun=%s", (alwaysRun) =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decode({
          ...input,
          schedule: { type: "interval", everyMs: 60_000, checkin: true, alwaysRun },
        }),
      );
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(1);
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(alwaysRun ? 2 : 1);
      expect((yield* service.list()).tasks[0]?.lastRunStatus).toBe(
        alwaysRun ? "succeeded" : "skipped",
      );
      const { runs } = yield* service.listRuns({ id: task.id });
      expect(runs).toHaveLength(2);
      expect(runs[0]?.status).toBe(alwaysRun ? "running" : "skipped");
      expect(runs[0]?.trigger.type).toBe("schedule");
      // Changing a wake condition is new work, even when no child changed.
      yield* service.upsert(
        yield* decode({
          ...input,
          commandId: "other-wake",
          schedule: {
            type: "interval",
            everyMs: 60_000,
            wakeWhen: { type: "thread_finished", threadId: "other" },
          },
        }),
      );
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(alwaysRun ? 3 : 2);
      yield* service.delete({ id: task.id });
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("idle check-ins retain their baseline across restart and detect queue changes", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const sql = yield* SqlClient.SqlClient;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(
        yield* decode({
          ...input,
          schedule: { type: "interval", everyMs: 1_800_000, idleCheckin: true },
        }),
      );
      yield* TestClock.adjust("30 minutes");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(1);
    }).pipe(Effect.provide(f.layer));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* TestClock.adjust("30 minutes");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(1);
      expect((yield* service.list()).tasks[0]?.lastRunStatus).toBe("skipped");
      yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES ('queued', 'thread:main', 1, 'codex', 'queued', '2026-01-01T00:00:00Z', '{}')`;
      yield* TestClock.adjust("30 minutes");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(1);
      yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'cancelled' WHERE run_id = 'queued'`;
      yield* TestClock.adjust("30 minutes");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(2);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("idle check-ins reset on terminal runs and never fire during work", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const { task } = yield* service.upsert(
        yield* decode({
          ...input,
          schedule: { type: "interval", everyMs: 1_800_000, idleCheckin: true },
        }),
      );
      const updates = yield* Queue.unbounded<unknown>();
      yield* service.subscribeList().pipe(
        Stream.runForEach((list) => Queue.offer(updates, list)),
        Effect.forkScoped,
      );
      yield* Queue.take(updates);
      const startedAt = yield* DateTime.now;
      const run: OrchestrationV2Run = {
        id: RunId.make("idle-run"),
        threadId: ThreadId.make(input.threadId),
        ordinal: 1,
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        providerThreadId: null,
        userMessageId: MessageId.make("idle-input"),
        rootNodeId: null,
        activeAttemptId: null,
        status: "running",
        requestedAt: startedAt,
        startedAt,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };
      const publish = (value: OrchestrationV2Run) =>
        Effect.gen(function* () {
          const event: OrchestrationV2DomainEvent = {
            id: EventId.make(`idle:${value.status}:${value.ordinal}`),
            type: "run.updated",
            threadId: value.threadId,
            runId: value.id,
            occurredAt: yield* DateTime.now,
            payload: value,
          };
          yield* store.apply(event);
          yield* f.publish(event);
          yield* Queue.take(updates);
        });
      yield* publish(run);
      yield* TestClock.adjust("30 minutes");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(0);
      yield* Queue.take(updates);
      const completedAt = yield* DateTime.now;
      yield* publish({ ...run, status: "completed", completedAt });
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(
        DateTime.formatIso(DateTime.addDuration(completedAt, 1_800_000)),
      );
      yield* TestClock.adjust("29 minutes");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(0);
      yield* publish({
        ...run,
        id: RunId.make("idle-run-2"),
        ordinal: 2,
        status: "completed",
        completedAt: yield* DateTime.now,
      });
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(0);
      yield* TestClock.adjust("29 minutes");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(1);
      expect(
        (yield* service.list()).tasks.find((entry) => entry.id === task.id)?.lastRunStatus,
      ).toBe("succeeded");
    }).pipe(Effect.provide(Layer.mergeAll(f.layer, ProjectionStore.layer)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  { wakeWhen: { type: "thread_finished", threadId: "thread:child" }, kind: "run" },
  { wakeWhen: { type: "task_finished", task: "step 3" }, kind: "subagent" },
] as const)(
  "a $wakeWhen.type wake fires on its event, not after the interval",
  ({ wakeWhen, kind }) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const updates =
          yield* Queue.unbounded<ReadonlyArray<{ readonly nextRunAt: string | null }>>();
        yield* service.subscribeList().pipe(
          Stream.runForEach((list) => Queue.offer(updates, list.tasks)),
          Effect.forkScoped,
        );
        yield* service.upsert(
          yield* decode({ ...input, schedule: { type: "interval", everyMs: 3_600_000, wakeWhen } }),
        );
        // The save checks once; an unmet condition then waits for its event, with a slow backstop.
        yield* f.tick;
        expect(yield* Ref.get(f.sends)).toHaveLength(0);
        const occurredAt = yield* DateTime.now;
        const nowIso = DateTime.formatIso(occurredAt);
        expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(
          DateTime.formatIso(DateTime.addDuration(occurredAt, EVENT_WAKE_BACKSTOP_MS)),
        );
        if (kind === "run") {
          yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('child-run', 'thread:child', 1, 'codex', 'completed', '1970-01-01T00:00:00Z', '{}')`;
          yield* f.publish({
            id: EventId.make("child-run:completed"),
            type: "run.updated",
            threadId: ThreadId.make("thread:child"),
            occurredAt,
            payload: { threadId: ThreadId.make("thread:child"), status: "completed" },
          } as unknown as OrchestrationV2DomainEvent);
        } else {
          yield* sql`INSERT INTO orchestration_v2_projection_subagents (subagent_id, thread_id, parent_node_id, provider, origin, status, updated_at, payload_json)
        VALUES ('task-3', 'thread:main', 'root', 'codex', 'app_owned', 'completed', '1970-01-01T00:00:00Z', '{"title":"step 3"}')`;
          yield* f.publish({
            id: EventId.make("task-3:completed"),
            type: "subagent.updated",
            threadId: ThreadId.make(input.threadId),
            occurredAt,
            payload: { threadId: ThreadId.make(input.threadId), status: "completed" },
          } as unknown as OrchestrationV2DomainEvent);
        }
        // Buffered emissions can predate the event, so check stored state after each change.
        while ((yield* service.list()).tasks[0]?.nextRunAt !== nowIso) yield* Queue.take(updates);
        // No clock advance: the event made the wake due now.
        yield* f.tick;
        const sent = yield* Ref.get(f.sends);
        expect(sent).toHaveLength(1);
        expect(sent[0]?.origin).toMatchObject({ kind: "wake" });
      }).pipe(Effect.provide(f.layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a missed wake event is caught by the backstop check", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const sql = yield* SqlClient.SqlClient;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(
        yield* decode({
          ...input,
          schedule: {
            type: "interval",
            everyMs: 3_600_000,
            wakeWhen: { type: "thread_finished", threadId: "thread:child" },
          },
        }),
      );
      yield* f.tick;
      // The run finishes but no event arrives, as when the stream is down.
      yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('child-run', 'thread:child', 1, 'codex', 'completed', '1970-01-01T00:00:00Z', '{}')`;
      yield* TestClock.adjust("4 minutes");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(0);
      yield* TestClock.adjust("1 minute");
      yield* f.tick;
      expect(yield* Ref.get(f.sends)).toHaveLength(1);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("the wake event moves an already-due wake so a stale unmet check cannot clear it", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const sql = yield* SqlClient.SqlClient;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decode({
          ...input,
          schedule: {
            type: "interval",
            everyMs: 3_600_000,
            wakeWhen: { type: "thread_finished", threadId: "thread:child" },
          },
        }),
      );
      // A scheduler pass read the wake as due at this time and found the child still running.
      const staleDue = (yield* service.list()).tasks[0]?.nextRunAt ?? null;
      expect(staleDue).not.toBeNull();
      yield* TestClock.adjust("1 second");
      const occurredAt = yield* DateTime.now;
      const woken = yield* EventTriggers.dueWakesForEvent(
        {
          id: EventId.make("child-run:completed"),
          type: "run.updated",
          threadId: ThreadId.make("thread:child"),
          occurredAt,
          payload: { threadId: ThreadId.make("thread:child"), status: "completed" },
        } as unknown as OrchestrationV2DomainEvent,
        occurredAt,
      );
      expect(woken).toHaveLength(1);
      // That pass's guarded "unmet, wait for the event" write now misses.
      const cleared = yield* sql`UPDATE scheduled_tasks SET next_run_at = NULL
        WHERE task_id = ${task.id} AND next_run_at = ${staleDue} RETURNING task_id`;
      expect(cleared).toHaveLength(0);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
