import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type StatusSource,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as Settings from "../../../serverSettings.ts";
import { emptyWorkspace, ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";
import * as StatusSources from "../../../statusSources/StatusSources.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "./handlers.ts";
import { EnvironmentToolkit, type McpServerInput } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:preferences");
const threadId = ThreadId.make("thread:preferences");
const projectId = liveThreadShell(threadId).projectId;
const fakeDate = "2026-01-01T00:00:00.000Z";

it.effect("rechecks MCP write access after waiting and rejects inline credentials", () =>
  Effect.gen(function* () {
    const caller = yield* Ref.make<OrchestrationV2ThreadShell>(liveThreadShell(threadId));
    const current = yield* Ref.make(DEFAULT_SERVER_SETTINGS);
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
      Layer.mock(Project.ProjectService)({
        getById: () => Effect.succeedSome({} as never),
      }),
      Layer.mock(ThreadWorkspace)({}),
      Layer.mock(SecretRequests.SecretRequests)({}),
      Layer.mock(Settings.ServerSettingsService)({
        getSettings: Ref.get(current),
        updateSettings: (patch) =>
          Ref.updateAndGet(current, (settings) => applyServerSettingsPatch(settings, patch)),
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
      const writeServer = (authorization: string) =>
        toolkit
          .handle("t3_environment_preferences_update", {
            mcp: {
              name: "tracker",
              server: {
                url: "https://example.test/mcp",
                headers: { Authorization: authorization },
              },
            },
          })
          .pipe(Stream.unwrap, Stream.runCollect);
      const update = yield* writeServer("Bearer ${TRACKER_TOKEN}").pipe(Effect.forkChild);
      yield* Deferred.await(checked);
      yield* Ref.update(caller, (shell) => ({ ...shell, activeRunId: null }));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holder);
      const result = yield* Fiber.join(update);
      expect(result.at(-1)?.result).toMatchObject({ code: "parent_not_active" });
      expect((yield* Ref.get(current)).mcpServers).toEqual({});

      yield* Ref.set(caller, liveThreadShell(threadId));
      const rejected = yield* writeServer("Bearer literal-token");
      expect(rejected.at(-1)?.result).toMatchObject({ code: "invalid_request" });
      expect((yield* Ref.get(current)).mcpServers).toEqual({});

      const reference = yield* writeServer("Bearer ${TRACKER_TOKEN}");
      expect(reference.at(-1)?.result).toMatchObject({ code: "invalid_request" });
      expect(yield* Ref.get(current)).toEqual(DEFAULT_SERVER_SETTINGS);
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
          Layer.provideMerge(layerDependencies),
        ),
      ),
    );
  }),
);

const httpServer = { url: "https://example.test/mcp" };
const commandServer = { command: "/usr/bin/tracker", args: ["--stdio"] };
it.effect.each([
  {
    name: "defaults a URL server to the caller project and waits for human approval",
    operation: "http",
  },
  { name: "checks approval before saving a command server", operation: "command" },
  { name: "refuses an agent write to another project", operation: "other" },
  { name: "binds approval to the exact server configuration", operation: "binding" },
  { name: "requires a new approval after the first save", operation: "one-use" },
  { name: "discloses stored credential names when changing a URL", operation: "credentials" },
  { name: "replaces a superseded approval card", operation: "replaced" },
] as const)("$name", ({ operation }) =>
  Effect.gen(function* () {
    const storedToken = "fixture-stored-token";
    const initial =
      operation === "credentials"
        ? applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
            projectSettingsOverrides: {
              [projectId]: {
                mcpServers: {
                  tracker: {
                    enabled: true,
                    transport: {
                      type: "http",
                      url: "https://old.example.test/mcp",
                      headers: [{ name: "Authorization", value: storedToken, sensitive: true }],
                    },
                  },
                },
              },
            },
          })
        : DEFAULT_SERVER_SETTINGS;
    const current = yield* Ref.make(initial);
    const saves = yield* Ref.make(0);
    const approvals = yield* Ref.make(emptyWorkspace(threadId));
    const deps = Layer.mergeAll(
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
        getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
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
      Layer.mock(Project.ProjectService)({
        getById: () => Effect.succeedSome({} as never),
      }),
      Layer.mock(SecretRequests.SecretRequests)({}),
      Layer.mock(Settings.ServerSettingsService)({
        getSettings: Ref.get(current),
        updateSettings: (patch) =>
          Ref.updateAndGet(current, (old) => applyServerSettingsPatch(old, patch)),
        updateProjectMcpServer: (id, name, entry) =>
          Ref.update(saves, (count) => count + 1).pipe(
            Effect.andThen(
              Ref.updateAndGet(current, (old) =>
                applyServerSettingsPatch(old, {
                  projectSettingsOverrides: {
                    [id]: { mcpServers: entry === null ? {} : { [name]: entry } },
                  },
                }),
              ),
            ),
          ),
      }),
      Layer.mock(ThreadWorkspace)({
        get: () => Ref.get(approvals),
        questionAsk: ({ questions }) =>
          Ref.updateAndGet(approvals, (old) => ({
            ...old,
            questions: [
              ...old.questions.map((question) => {
                const replacement = questions.findIndex((q) => q.replaces === question.id);
                if (replacement === -1) return question;
                expect(["open", "deferred"]).toContain(question.state);
                return {
                  ...question,
                  state: "replaced" as const,
                  closedAt: fakeDate,
                  replacedBy: `Q${old.questions.length + replacement + 1}`,
                };
              }),
              ...questions.map((q, index) => ({
                id: `Q${old.questions.length + index + 1}`,
                prompt: q.prompt,
                ...(q.details === undefined ? {} : { details: q.details }),
                options: (q.options ?? []).map((o) => ({ ...o, description: o.description ?? "" })),
                recommendedOptionIds: [],
                multiSelect: false,
                state: "open" as const,
                answer: null,
                answeredBy: null,
                createdAt: fakeDate,
                closedAt: null,
                replacedBy: null,
              })),
            ],
          })),
      }),
    );
    yield* Effect.gen(function* () {
      const toolkit = yield* EnvironmentToolkit;
      const write = (server: McpServerInput, id?: ProjectId) =>
        toolkit
          .handle("t3_environment_preferences_update", {
            mcp: { name: "tracker", server, ...(id === undefined ? {} : { projectId: id }) },
          })
          .pipe(Stream.unwrap, Stream.runCollect);
      if (operation === "other") {
        const result = yield* write(httpServer, ProjectId.make("other"));
        expect(result.at(-1)?.result).toMatchObject({ code: "capability_denied" });
        expect(yield* Ref.get(current)).toEqual(DEFAULT_SERVER_SETTINGS);
        return;
      }
      const server = operation === "command" ? commandServer : httpServer;
      if (operation === "credentials") {
        const requested = yield* write({
          ...httpServer,
          headers: { Authorization: { stored: true } },
        });
        expect(requested.at(-1)?.result).toMatchObject({ approvalQuestionId: "Q1" });
        const details = (yield* Ref.get(approvals)).questions[0]?.details;
        expect(details).toContain(httpServer.url);
        expect(details).toContain('Stored credentials kept: ["Authorization"]');
        expect(details).not.toContain(storedToken);
        expect(yield* Ref.get(saves)).toBe(0);
        return;
      }

      const requested = yield* write(server);
      expect(requested.at(-1)?.result).toMatchObject({ approvalQuestionId: "Q1" });
      expect(yield* Ref.get(current)).toEqual(initial);
      expect((yield* Ref.get(approvals)).questions).toMatchObject([
        {
          id: "Q1",
          details: operation === "command" ? '["/usr/bin/tracker","--stdio"]' : httpServer.url,
        },
      ]);
      const changed = { ...server, enabled: false };
      if (operation === "replaced") {
        const replacement = yield* write(changed);
        expect(replacement.at(-1)?.result).toMatchObject({ approvalQuestionId: "Q2" });
        expect((yield* Ref.get(approvals)).questions).toMatchObject([
          { id: "Q1", state: "replaced", replacedBy: "Q2" },
          { id: "Q2", state: "open" },
        ]);
        expect(yield* Ref.get(saves)).toBe(0);
        return;
      }

      const answer = (answeredBy: "agent" | "user") =>
        Ref.update(approvals, (old) => ({
          ...old,
          questions: old.questions.map((q) => ({
            ...q,
            answeredBy,
            state: "answered" as const,
            closedAt: fakeDate,
            answer: { chosenOptionIds: ["approve"], notes: "", submittedAt: fakeDate },
          })),
        }));
      yield* answer("agent");
      yield* write(server);
      expect(yield* Ref.get(saves)).toBe(0);

      yield* answer("user");
      if (operation === "binding") {
        const rejected = yield* write(changed);
        expect(rejected.at(-1)?.result).toMatchObject({ approvalQuestionId: "Q2" });
        expect(yield* Ref.get(current)).toEqual(initial);
        expect(yield* Ref.get(saves)).toBe(0);
        return;
      }

      yield* write(server);
      const saved = yield* Ref.get(current);
      expect(saved.mcpServers).toEqual({});
      expect(saved.projectSettingsOverrides[projectId]?.mcpServers?.tracker?.transport?.type).toBe(
        operation === "command" ? "stdio" : "http",
      );
      expect(yield* Ref.get(saves)).toBe(1);

      if (operation === "one-use") {
        const retried = yield* write(server);
        expect(retried.at(-1)?.result).toMatchObject({ approvalQuestionId: "Q2" });
        expect(yield* Ref.get(saves)).toBe(1);
      }
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(Layer.provideMerge(deps)),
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
