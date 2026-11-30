import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type StatusSource,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as Settings from "../../../serverSettings.ts";
import * as StatusSources from "../../../statusSources/StatusSources.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "./handlers.ts";
import { EnvironmentToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:preferences");
const threadId = ThreadId.make("thread:preferences");

it.effect("refuses a preferences update when the caller's turn ends while it waits", () =>
  Effect.gen(function* () {
    const caller = yield* Ref.make<OrchestrationV2ThreadShell>(liveThreadShell(threadId));
    const updates = yield* Ref.make(0);
    const checked = yield* Deferred.make<void>();
    const layerDependencies = Layer.mergeAll(
      Layer.mock(StatusSources.StatusSources)({ list: () => Effect.succeed([]) }),
      Layer.mock(HostResources.HostResources)({
        read: Effect.succeed({
          sampledAt: 0,
          cpuUtilization: 0.25,
          cpuCount: 8,
          totalMemoryBytes: 1024,
          availableMemoryBytes: 64,
          pressure: { cpu: "none", memory: "elevated", disk: "none" },
          diskFreeBytes: null,
          diskTotalBytes: null,
        }),
      }),
      ThreadCommandExecutor.layer,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId,
        requestNamespace: "provider:preferences",
        thread: {
          threadId,
          providerSessionId: "provider:preferences",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () =>
          Ref.get(caller).pipe(Effect.tap(() => Deferred.succeed(checked, undefined))),
      }),
      Layer.mock(Environment.ServerEnvironment)({
        getDescriptor: Effect.succeed({
          environmentId,
          label: "Test",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0",
          capabilities: { repositoryIdentity: false },
        }),
      }),
      Layer.mock(Settings.ServerSettingsService)({
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        updateSettings: () =>
          Ref.update(updates, (count) => count + 1).pipe(Effect.as(DEFAULT_SERVER_SETTINGS)),
      }),
    );
    yield* Effect.gen(function* () {
      const toolkit = yield* EnvironmentToolkit;
      const read = yield* toolkit
        .handle("t3_environment_read", {})
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(read.at(-1)?.result).toMatchObject({
        machine: {
          cpuUtilization: 0.25,
          availableMemoryBytes: 64,
          pressure: { memory: "elevated" },
        },
      });
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const held = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const holder = yield* executor
        .withLock(
          threadId,
          Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release))),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(held);
      const update = yield* toolkit
        .handle("t3_environment_preferences_update", { newWorktreesStartFromOrigin: true })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.forkChild);
      yield* Deferred.await(checked);
      yield* Ref.update(caller, (shell) => ({ ...shell, activeRunId: null }));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holder);
      const result = yield* Fiber.join(update);
      expect(result.at(-1)?.result).toMatchObject({ code: "parent_not_active" });
      expect(yield* Ref.get(updates)).toBe(0);
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
          Layer.provideMerge(layerDependencies),
        ),
      ),
    );
  }),
);

it.effect("shows a linked environment only this machine's own shared status sources", () =>
  Effect.gen(function* () {
    const source = (id: string, shared: boolean, mirrored = false): StatusSource => ({
      config: {
        id,
        name: id,
        kind: "webhook",
        icon: "activity",
        intervalSeconds: 60,
        timeoutSeconds: 10,
        snoozedUntil: null,
        target: "",
        hasCredentials: false,
        shared,
      },
      latest: { source: id, state: "ok", summary: "", items: [] },
      lastTransition: null,
      ...(mirrored ? { origin: { environmentId, label: "Elsewhere" } } : {}),
    });
    const sources = [
      source("shared", true),
      source("private", false),
      source("mirror", true, true),
    ];
    const read = (linked: boolean) =>
      Effect.gen(function* () {
        const toolkit = yield* EnvironmentToolkit;
        const result = yield* toolkit
          .handle("t3_status_sources", {})
          .pipe(Stream.unwrap, Stream.runCollect);
        const sources = result.at(-1)!.result as ReadonlyArray<StatusSource>;
        return sources.map((entry) => entry.config.id);
      }).pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                Layer.mock(StatusSources.StatusSources)({ list: () => Effect.succeed(sources) }),
                Layer.mock(HostResources.HostResources)({}),
                ThreadCommandExecutor.layer,
                Layer.succeed(McpInvocationContext.McpInvocationContext, {
                  environmentId,
                  requestNamespace: "client:status",
                  thread: undefined,
                  client: {
                    sessionId: "session:status",
                    label: "Peer",
                    access: "read-only",
                    linked,
                  },
                  capabilities: new Set(["orchestration" as const]),
                  issuedAt: 0,
                }),
                Layer.mock(ThreadManagement.ThreadManagementService)({}),
                Layer.mock(Environment.ServerEnvironment)({}),
                Layer.mock(Settings.ServerSettingsService)({}),
              ),
            ),
          ),
        ),
      );
    expect(yield* read(false)).toEqual(["shared", "private", "mirror"]);
    expect(yield* read(true)).toEqual(["shared"]);
  }),
);
