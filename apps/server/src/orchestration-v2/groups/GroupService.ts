import {
  GroupDispatchInput,
  GroupError,
  GroupImportInput,
  GroupMembershipActor,
  GroupMembershipId,
  type GroupCommand,
  type GroupCommandResult,
  type GroupProjection,
  type ProjectId,
  type ThreadId,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Hex from "effect/encoding/Hex";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { EventSinkV2 } from "../EventSink.ts";
import { GroupDecision } from "./GroupDecision.ts";
import { readGroupProjection, recordGroupChange } from "./GroupStore.ts";

export class GroupService extends Context.Service<
  GroupService,
  {
    readonly dispatch: (
      input: GroupDispatchInput,
      actor?: GroupMembershipActor,
    ) => Effect.Effect<GroupCommandResult, GroupError>;
    readonly importGroups: (
      input: GroupImportInput,
    ) => Effect.Effect<GroupCommandResult, GroupError>;
    readonly list: (threadId?: ThreadId) => Effect.Effect<GroupProjection, GroupError>;
    readonly subscribe: () => Stream.Stream<GroupProjection, GroupError>;
  }
>()("weave/orchestration-v2/groups/GroupService") {}

const userActor = { kind: "user" } as const;
const isGroupError = Schema.is(GroupError);
const encodeIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const GroupRequest = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("dispatch"),
    request: GroupDispatchInput,
    actor: GroupMembershipActor,
  }),
  Schema.Struct({ type: Schema.Literal("import"), request: GroupImportInput }),
]);
const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(GroupRequest));

function storageError(cause: unknown) {
  return isGroupError(cause) ? cause : new GroupError({ reason: "storage", cause });
}

function importCommands(
  groups: GroupImportInput["groups"],
  threads: ReadonlyMap<ThreadId, ProjectId>,
  projects: ReadonlySet<ProjectId>,
): Result.Result<ReadonlyArray<GroupCommand>, GroupError> {
  const commands: GroupCommand[] = [];
  for (const group of groups) {
    const counts = new Map<ProjectId, number>();
    const members = [...new Set(group.threadIds)].filter((threadId) => threads.has(threadId));
    for (const threadId of members) {
      const project = threads.get(threadId)!;
      if (projects.has(project)) counts.set(project, (counts.get(project) ?? 0) + 1);
    }
    const home =
      [...counts].sort(([, left], [, right]) => right - left)[0]?.[0] ?? group.fallbackProjectId;
    if (home === undefined) return Result.fail(new GroupError({ reason: "project-not-found" }));
    commands.push({
      type: "group.create",
      groupId: group.groupId,
      homeProjectId: home,
      name: group.name,
    });
    for (const threadId of members)
      commands.push({ type: "membership.add", threadId, groupId: group.groupId });
  }
  return Result.succeed(commands);
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const sink = yield* EventSinkV2;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const identity = yield* ServerEnvironmentIdentity;
  const environmentId = yield* identity.getEnvironmentId;

  const list = Effect.fn("GroupService.list")(function* (threadId?: ThreadId) {
    return yield* readGroupProjection(
      sql,
      threadId === undefined ? undefined : { environmentId, threadId },
    ).pipe(Effect.mapError(storageError));
  });

  const commit = Effect.fn("GroupService.commit")(
    function* (input: typeof GroupRequest.Type) {
      const requestBytes = new TextEncoder().encode(yield* encodeRequest(input));
      const requestDigest = Hex.encode(yield* digest.digest(Digest.sha256, requestBytes));
      const commandId = input.request.commandId;
      return yield* sink.commitGroupChange(
        Effect.gen(function* () {
          const [receipt] = yield* sql<{
            readonly sequence: number;
            readonly request_digest: string;
          }>`
          SELECT sequence, request_digest FROM orchestration_group_events WHERE command_id = ${commandId}
        `;
          if (receipt !== undefined) {
            return receipt.request_digest === requestDigest
              ? { sequence: receipt.sequence }
              : yield* new GroupError({ reason: "command-id-conflict" });
          }

          const threadIds =
            input.type === "import"
              ? input.request.groups.flatMap((group) => group.threadIds)
              : input.request.commands.flatMap((command) =>
                  command.type === "membership.add" ? [command.threadId] : [],
                );
          const threads = new Map(
            (yield* sql<{ readonly thread_id: ThreadId; readonly project_id: ProjectId }>`
            SELECT thread_id, project_id FROM orchestration_v2_projection_threads
            WHERE deleted_at IS NULL
              AND thread_id IN (SELECT value FROM json_each(${yield* encodeIds(threadIds)}))
          `).map(({ thread_id, project_id }) => [thread_id, project_id]),
          );

          const projectIds =
            input.type === "import"
              ? [
                  ...threads.values(),
                  ...input.request.groups.flatMap((group) =>
                    group.fallbackProjectId === undefined ? [] : [group.fallbackProjectId],
                  ),
                ]
              : input.request.commands.flatMap((command) =>
                  command.type === "group.create" ? [command.homeProjectId] : [],
                );
          const projects = new Set(
            (yield* sql<{ readonly project_id: ProjectId }>`
            SELECT project_id FROM projection_projects
            WHERE deleted_at IS NULL
              AND project_id IN (SELECT value FROM json_each(${yield* encodeIds(projectIds)}))
          `).map(({ project_id }) => project_id),
          );

          const commands =
            input.type === "import"
              ? yield* Effect.fromResult(importCommands(input.request.groups, threads, projects))
              : input.request.commands;

          const before = yield* list();
          const now = DateTime.formatIso(yield* DateTime.now);
          const decision = new GroupDecision(before, now);
          const liveThreads = new Set(threads.keys());
          for (const command of commands) {
            const failure = decision.apply(command, {
              environmentId,
              actor: input.type === "dispatch" ? input.actor : userActor,
              projects,
              threads: liveThreads,
              membershipId:
                command.type === "membership.add"
                  ? GroupMembershipId.make(yield* random.uuidV4())
                  : undefined,
            });
            if (failure !== undefined) return yield* failure;
          }

          return {
            sequence: yield* recordGroupChange(sql, {
              type: input.type === "import" ? "groups.imported" : "groups.dispatched",
              command: { id: commandId, requestDigest },
              before,
              after: decision.snapshot(),
              now,
            }),
          };
        }),
      );
    },
    (effect) => effect.pipe(Effect.mapError(storageError)),
  );

  return GroupService.of({
    list,
    dispatch: Effect.fn("GroupService.dispatch")(
      (request: GroupDispatchInput, actor: GroupMembershipActor = userActor) =>
        commit({ type: "dispatch", request, actor }),
    ),
    importGroups: Effect.fn("GroupService.importGroups")((request: GroupImportInput) =>
      commit({ type: "import", request }),
    ),
    subscribe: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* sink.subscribeGroupChanges;
          const snapshot = yield* list();
          return Stream.concat(
            Stream.make(snapshot),
            Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list())),
          ).pipe(Stream.changesWith((left, right) => left.sequence === right.sequence));
        }),
      ),
  });
});

export const layer = Layer.effect(GroupService, make).pipe(
  Layer.provide(Layer.merge(Digest.layerWebCrypto, SecureRandom.layerWebCrypto)),
);
