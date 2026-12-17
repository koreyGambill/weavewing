import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type ThreadRecordEntry,
  ThreadRecordError,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadRecord from "../../../threadRecord/ThreadRecord.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const fullAccessThread = ThreadId.make("override-caller-full-access");
const limitedThread = ThreadId.make("override-caller-limited");
const fencedThread = ThreadId.make("override-caller-fenced");
const worker = ThreadId.make("override-worker");
/** An entry the mock record holds with a project scope; every other id is thread-scoped. */
const projectEntry = "00000000-0000-4000-8000-0000000000aa";
const threadEntry = "00000000-0000-4000-8000-0000000000bb";

const scopeFor = (
  threadId: ThreadId,
  capabilities: ReadonlyArray<Invocation.McpCapability> = ["orchestration"],
): Invocation.McpInvocationScope => ({
  environmentId: EnvironmentId.make("override-environment"),
  requestNamespace: "override-session",
  issuedAt: 0,
  capabilities: new Set(capabilities),
  thread: {
    threadId,
    providerSessionId: "override-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
});

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "override-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "override-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const entry = (threadId: ThreadId, id: string): ThreadRecordEntry =>
  ({
    kind: "decision",
    label: "Test slots",
    text: "Leave test slots free.",
    appliesTo: "Every project here",
    until: "2099-01-01T00:00:00Z",
    id,
    threadId,
    revision: 1,
    position: 1,
    author: "agent",
    writtenAt: "2026-01-01T00:00:00.000Z",
    state: "active",
  }) as ThreadRecordEntry;

const written: Array<{ readonly method: string; readonly threadId: ThreadId }> = [];

/** Runs the caller's reach check where the real record would: on a broad scope, asked or stored. */
const record = Layer.mock(ThreadRecord.ThreadRecord)({
  applyOverride: <E>(
    input: { readonly threadId: ThreadId; readonly scope?: string },
    _actor: ThreadId,
    beyondThread: Effect.Effect<void, E>,
  ) =>
    Effect.gen(function* () {
      if (input.scope === "project" || input.scope === "everywhere") yield* beyondThread;
      written.push({ method: "apply", threadId: input.threadId });
      return entry(input.threadId, threadEntry);
    }),
  updateOverride: <E>(
    input: { readonly threadId: ThreadId; readonly id: string },
    _actor: ThreadId,
    beyondThread: Effect.Effect<void, E>,
  ) =>
    Effect.gen(function* () {
      if (input.id === projectEntry) yield* beyondThread;
      written.push({ method: "update", threadId: input.threadId });
      return entry(input.threadId, input.id);
    }),
  endOverride: <E>(
    input: { readonly threadId: ThreadId; readonly id: string },
    _actor: ThreadId,
    beyondThread: Effect.Effect<void, E>,
  ) =>
    Effect.gen(function* () {
      if (input.id === projectEntry) yield* beyondThread;
      if (input.id === "00000000-0000-4000-8000-0000000000cc") {
        return yield* new ThreadRecordError({ code: "conflict" });
      }
      written.push({ method: "end", threadId: input.threadId });
      return entry(input.threadId, input.id);
    }),
});

const call = (
  name: string,
  args: Record<string, unknown>,
  invocation: Invocation.McpInvocationScope,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(Invocation.McpInvocationContext, invocation),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  }).pipe(
    Effect.provide(
      McpHttpServer.layerThreadRecordToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(record),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed({
                ...McpToolAccessTestkit.liveThreadShell(id, {
                  runtimeMode: id === limitedThread ? "auto" : "full-access",
                }),
                ...(id === fencedThread
                  ? { linkOrigin: { sessionId: "peer-session", label: "Laptop", access: "auto" } }
                  : {}),
              } as never),
          }),
        ),
      ),
    ),
  );

const override = {
  label: "Test slots",
  text: "Leave test slots free.",
  appliesTo: "Every project here",
  until: "2099-01-01T00:00:00Z",
};
const apply = (scope?: "thread" | "project" | "everywhere", threadId?: ThreadId) => ({
  override,
  reason: "A priority run needs the slots.",
  ...(scope === undefined ? {} : { scope }),
  ...(threadId === undefined ? {} : { threadId }),
});
const change = (id: string) => ({ id, expectedRevision: 1, reason: "The run finished." });

const refusal = (result: { readonly isError?: boolean | undefined; readonly content: unknown }) => {
  expect(result.isError).toBe(true);
  return JSON.stringify(result.content);
};

it.effect("lets a full-access caller apply, update and end overrides at every scope", () =>
  Effect.gen(function* () {
    written.length = 0;
    const lead = scopeFor(fullAccessThread);
    for (const scope of ["thread", "project", "everywhere"] as const) {
      expect((yield* call("override_apply", apply(scope, worker), lead)).isError).toBeFalsy();
    }
    expect(
      (yield* call("override_update", { ...change(projectEntry), override }, lead)).isError,
    ).toBeFalsy();
    expect((yield* call("override_end", change(projectEntry), lead)).isError).toBeFalsy();
    expect(written.map(({ method }) => method)).toEqual([
      "apply",
      "apply",
      "apply",
      "update",
      "end",
    ]);
  }),
);

it.effect("keeps a caller below full access to overrides that reach one thread", () =>
  Effect.gen(function* () {
    written.length = 0;
    const limited = scopeFor(limitedThread);
    expect((yield* call("override_apply", apply(), limited)).isError).toBeFalsy();
    expect((yield* call("override_apply", apply("thread"), limited)).isError).toBeFalsy();
    expect(
      (yield* call("override_update", { ...change(threadEntry), override }, limited)).isError,
    ).toBeFalsy();
    expect((yield* call("override_end", change(threadEntry), limited)).isError).toBeFalsy();
    for (const scope of ["project", "everywhere"] as const) {
      expect(refusal(yield* call("override_apply", apply(scope), limited))).toContain(
        "full-access/default",
      );
    }
    expect(
      refusal(yield* call("override_update", { ...change(projectEntry), override }, limited)),
    ).toContain("full-access/default");
    expect(refusal(yield* call("override_end", change(projectEntry), limited))).toContain(
      "full-access/default",
    );
    expect(written).toEqual([
      { method: "apply", threadId: limitedThread },
      { method: "apply", threadId: limitedThread },
      { method: "update", threadId: limitedThread },
      { method: "end", threadId: limitedThread },
    ]);
  }),
);

it.effect("keeps fenced linked work and callers without orchestration to one thread", () =>
  Effect.gen(function* () {
    written.length = 0;
    const fenced = scopeFor(fencedThread);
    expect((yield* call("override_apply", apply(), fenced)).isError).toBeFalsy();
    expect(refusal(yield* call("override_apply", apply("everywhere"), fenced))).toContain(
      "through a linked environment",
    );
    expect(refusal(yield* call("override_end", change(projectEntry), fenced))).toContain(
      "through a linked environment",
    );
    const withoutOrchestration = scopeFor(fullAccessThread, []);
    expect((yield* call("override_apply", apply(), withoutOrchestration)).isError).toBeFalsy();
    expect(
      refusal(yield* call("override_apply", apply("project"), withoutOrchestration)),
    ).toContain("cannot control threads");
    expect(written).toEqual([
      { method: "apply", threadId: fencedThread },
      { method: "apply", threadId: fullAccessThread },
    ]);
  }),
);

it.effect("still reports the record's own refusals", () =>
  Effect.gen(function* () {
    const result = yield* call(
      "override_end",
      change("00000000-0000-4000-8000-0000000000cc"),
      scopeFor(limitedThread),
    );
    expect(refusal(result)).toContain("invalid_request");
  }),
);
