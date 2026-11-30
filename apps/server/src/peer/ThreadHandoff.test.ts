import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  OrchestratorMcpFailure,
  type OrchestrationV2ServerCommand,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  ThreadTransferTarget,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as ThreadHandoff from "./ThreadHandoff.ts";

const now = "2026-11-30T10:00:00.000Z";
const provider = ProviderInstanceId.make("codex");
const project = {
  id: ProjectId.make("example"),
  title: "Example",
  workspaceRoot: "/example",
  defaultModelSelection: { instanceId: provider, model: "gpt-5.4" },
  scripts: [],
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
};
const source = {
  environmentId: EnvironmentId.make("laptop"),
  threadId: ThreadId.make("original"),
  title: "Thread from laptop",
};
const origin = {
  sessionId: "laptop-session",
  label: "Laptop",
  access: "approval-required",
} as const;
const input = {
  projectId: project.id,
  title: source.title,
  messages: [
    { role: "user", text: "Check the migration", createdAt: now },
    { role: "assistant", text: "The upgrade preserves history.", createdAt: now },
  ],
} as const;

const layerFor = (options?: {
  readonly dispatch: ThreadManagement.ThreadManagementService["Service"]["dispatch"];
  readonly call: PeerMcpClient.PeerMcpClient["Service"]["call"];
}) =>
  ThreadHandoff.layer.pipe(
    Layer.provide(EventSink.layer),
    Layer.provide(
      Layer.unwrap(
        Effect.gen(function* () {
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          return Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) => projections.getThreadShell(id).pipe(Effect.orDie),
            getThreadSnapshot: (id) => projections.getThreadSnapshot(id).pipe(Effect.orDie),
            ensureLegacyTranscript: () => Effect.void,
            ...(options && { dispatch: options.dispatch }),
          });
        }),
      ),
    ),
    Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
    Layer.provide(Sqlite.layerMemory),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("desktop")),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: () => Effect.succeed(Option.some(project)),
        }),
        Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
        Layer.mock(PeerLinks.PeerLinks)({
          enabled: Effect.succeed(true),
          get: () =>
            Effect.succeed(
              Option.some({
                environmentId: source.environmentId,
                label: origin.label,
                urls: [],
                access: origin.access,
                linkedAt: DateTime.makeUnsafe(now),
                expiresAt: DateTime.makeUnsafe(now),
                lastReachedAt: null,
                lastError: null,
              }),
            ),
        }),
        Layer.mock(PeerMcpClient.PeerMcpClient)(options ? { call: options.call } : {}),
        Layer.mock(Orchestrator.OrchestratorV2)({
          getTranscriptByteFloor: () => Effect.succeed(0),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([
            {
              instanceId: provider,
              enabled: true,
              installed: true,
              auth: { status: "authenticated" },
            } as ServerProvider,
          ]),
        }),
      ),
    ),
  );

it.effect("imports portable dialogue once and fences retries to the sending link", () =>
  Effect.gen(function* () {
    const handoff = yield* ThreadHandoff.ThreadHandoff;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const first = yield* handoff.receive(input, source, origin, "plan");
    const retry = yield* handoff.receive(input, source, origin, "plan");
    expect(retry).toEqual(first);

    const projection = yield* projections.getThreadProjection(first.targetThreadId);
    expect(projection.thread).toMatchObject({
      continuedFrom: { ...source, environmentLabel: origin.label },
      linkOrigin: origin,
      historyOrigin: "v1_import",
      activeProviderThreadId: null,
      runtimeMode: "approval-required",
      interactionMode: "plan",
    });
    expect(projection.visibleTurnItems.map(({ item }) => item)).toMatchObject([
      { type: "user_message", text: input.messages[0].text, runId: null },
      { type: "assistant_message", text: input.messages[1].text, runId: null },
    ]);
    expect(projection.runs).toEqual([]);
    expect(yield* projections.getThreadShell(first.targetThreadId)).toMatchObject({
      continuedFrom: { ...source, environmentLabel: origin.label },
    });

    const otherLink = yield* handoff
      .receive(input, source, { ...origin, sessionId: "other" }, "plan")
      .pipe(Effect.flip);
    expect(otherLink.code).toBe("invalid_request");
  }).pipe(Effect.provide(layerFor())),
);

it.effect("archives only after the linked server accepts the conversation", () => {
  const archives: OrchestrationV2ServerCommand[] = [];
  let reachable = false;
  const remoteThread = ThreadId.make("arrived");
  const layer = layerFor({
    dispatch: (command) =>
      Effect.sync(() => {
        archives.push(command);
        return { sequence: 1, storedEvents: [] };
      }),
    call: (request) =>
      Effect.gen(function* () {
        expect(request.tool).toBe("t3_thread_transfer");
        expect(request.arguments).toMatchObject({
          projectId: project.id,
          action: "handoff",
          conversation: { title: source.title, messages: input.messages },
        });
        expect(archives).toEqual([]);
        if (!reachable)
          return yield* new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Destination unavailable.",
          });
        expect(request.success).toBe(ThreadTransferTarget);
        return { sequence: 1, targetThreadId: remoteThread } as typeof request.success.Type;
      }),
  });
  return Effect.gen(function* () {
    const handoff = yield* ThreadHandoff.ThreadHandoff;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const { targetThreadId: threadId } = yield* handoff.receive(input, source, origin, "plan");
    const { snapshotSequence } = yield* projections.getThreadSnapshot(threadId);
    const request = { threadId, destination: source.environmentId, projectId: project.id };
    expect((yield* handoff.move(request).pipe(Effect.flip)).message).toBe(
      "Destination unavailable.",
    );
    expect(archives).toEqual([]);

    reachable = true;
    expect(yield* handoff.move(request)).toEqual({
      sequence: 1,
      targetThreadId: remoteThread,
      continuation: {
        environmentId: source.environmentId,
        environmentLabel: origin.label,
        threadId: remoteThread,
        sourceArchived: true,
      },
    });
    expect(archives).toMatchObject([
      {
        type: "thread.archive",
        threadId,
        handoff: {
          snapshotSequence,
          target: { environmentId: source.environmentId, threadId: remoteThread },
        },
      },
    ]);
  }).pipe(Effect.provide(layer));
});
