import {
  EnvironmentId,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import {
  setThreadComposerError,
  threadComposerErrorsAtom,
} from "../../state/thread-composer-error";
import { canCompactThreadContext, compactThreadContext } from "./manual-compaction";
import { runRewindWithSummary } from "./rewind-with-summary";

const provider = (overrides: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: ProviderInstanceId.make("agent-a"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [{ name: "compact", description: "Summarize the conversation" }],
  skills: [],
  ...overrides,
});

const eligible = {
  connected: true,
  threadStatus: "live",
  hasCompactableConversation: true,
  provider: provider(),
  projectCwd: "/workspace/project",
  modelUnavailable: false,
  working: false,
  awaitingUser: false,
  queuedMessageCount: 0,
  serverQueue: { isHeld: false, queuedRuns: [] },
  editingQueuedMessage: false,
  pendingHandoff: false,
  startingThread: false,
} as const;

describe("canCompactThreadContext", () => {
  it("allows an idle, connected thread whose provider offers /compact", () => {
    expect(canCompactThreadContext(eligible)).toBe(true);
  });

  it.each([
    ["offline", { connected: false }],
    ["cached thread", { threadStatus: "cached" }],
    ["connected while the thread is catching up", { threadStatus: "synchronizing" }],
    ["nothing to compact", { hasCompactableConversation: false }],
    ["no selected provider", { provider: undefined }],
    ["provider without /compact", { provider: provider({ slashCommands: [] }) }],
    ["disabled provider", { provider: provider({ enabled: false }) }],
    ["unavailable provider", { provider: provider({ availability: "unavailable" }) }],
    ["unavailable model", { modelUnavailable: true }],
    ["agent working", { working: true }],
    ["question or approval waiting", { awaitingUser: true }],
    ["unsent queued message", { queuedMessageCount: 1 }],
    ["held server run with no local message", { serverQueue: { isHeld: true, queuedRuns: [{}] } }],
    [
      "queued server run with no local message",
      { serverQueue: { isHeld: false, queuedRuns: [{}] } },
    ],
    ["server queue not loaded", { serverQueue: null }],
    ["queued message being edited", { editingQueuedMessage: true }],
    ["provider switch pending", { pendingHandoff: true }],
    ["thread still starting", { startingThread: true }],
  ] as const)("rejects compaction when %s", (_reason, override) => {
    expect(canCompactThreadContext({ ...eligible, ...override })).toBe(false);
  });
});

describe("compactThreadContext", () => {
  const thread = {
    environmentId: EnvironmentId.make("environment-a"),
    id: ThreadId.make("thread-a"),
    runtimeMode: "full-access",
  } as const;
  const modelSelection = { instanceId: ProviderInstanceId.make("agent-a"), model: "model-a" };
  const threadKey = "environment-a:thread-a";
  const baseRequest = {
    thread,
    modelSelection,
    messageId: MessageId.make("message-a"),
    createdAt: "2026-11-30T00:00:00.000Z",
    canStart: () => true,
    appliedThreadAtom: Atom.make({ sequence: 1, status: "live" as const }),
    onFailureWithComposerError: () => {},
  } as const;

  afterEach(() => {
    appAtomRegistry.set(threadComposerErrorsAtom, {});
  });

  it("sends /compact alone as a command turn with the selected model", async () => {
    const requests: unknown[] = [];
    await compactThreadContext({
      ...baseRequest,
      startTurn: async (request) => {
        requests.push(request);
        return AsyncResult.success({ sequence: 1 });
      },
    });

    expect(requests).toEqual([
      {
        environmentId: thread.environmentId,
        input: {
          creationSource: "mobile",
          threadId: thread.id,
          message: {
            messageId: "message-a",
            origin: { kind: "system", event: "command" },
            role: "user",
            text: "/compact",
            attachments: [],
          },
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          dispatchMode: "start",
          resendAfterSocketLoss: false,
          createdAt: "2026-11-30T00:00:00.000Z",
        },
      },
    ]);
    expect(appAtomRegistry.get(threadComposerErrorsAtom)).toEqual({});
  });

  it("blocks repeat compaction and summary rewind until the command is reflected", async () => {
    let calls = 0;
    const appliedThreadAtom = Atom.make({ sequence: 0, status: "live" as const });
    let settle: () => void = () => {};
    const startTurn = () => {
      calls += 1;
      return new Promise<ReturnType<typeof AsyncResult.success<{ sequence: number }>>>(
        (resolve) => {
          settle = () => resolve(AsyncResult.success({ sequence: calls }));
        },
      );
    };
    const send = () =>
      compactThreadContext({
        ...baseRequest,
        messageId: MessageId.make(`message-${calls}`),
        appliedThreadAtom,
        startTurn,
      });

    let rewindCalls = 0;
    const rewind = () =>
      runRewindWithSummary({
        threadKey,
        messageId: MessageId.make("reply-a"),
        ready: () => true,
        rewind: async () => {
          rewindCalls += 1;
          return AsyncResult.success(undefined);
        },
      });

    const first = send();
    await rewind();
    await send();
    settle();
    await first;
    expect(calls).toBe(1);

    const beforeProjection = send();
    const callsBeforeProjection = calls;
    settle();
    await beforeProjection;
    expect(callsBeforeProjection).toBe(1);
    await rewind();
    expect(rewindCalls).toBe(0);

    appAtomRegistry.set(appliedThreadAtom, { sequence: 2, status: "live" });
    await rewind();
    expect(rewindCalls).toBe(1);
    const again = send();
    settle();
    await again;
    expect(calls).toBe(2);
  });

  it.each([{ queuedMessageCount: 1 }, { threadStatus: "synchronizing" }] as const)(
    "does not dispatch when conditions changed after the button was offered: %j",
    async (override) => {
      const requests: unknown[] = [];
      await compactThreadContext({
        ...baseRequest,
        canStart: () => canCompactThreadContext({ ...eligible, ...override }),
        startTurn: async (request) => {
          requests.push(request);
          return AsyncResult.success({ sequence: 1 });
        },
      });
      expect(requests).toEqual([]);
    },
  );

  it("clears its own error on retry and preserves another send's error", async () => {
    await compactThreadContext({
      ...baseRequest,
      startTurn: async () => AsyncResult.failure(Cause.fail(new Error("Provider is busy."))),
    });

    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]?.message).toBe(
      "Provider is busy.",
    );

    const retry = () =>
      compactThreadContext({
        ...baseRequest,
        startTurn: async () => AsyncResult.success({ sequence: 1 }),
      });
    await retry();
    expect(appAtomRegistry.get(threadComposerErrorsAtom)).toEqual({});

    setThreadComposerError(threadKey, "Failed to send message.", "message-b");
    await retry();
    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]?.message).toBe(
      "Failed to send message.",
    );

    const compactFailures: string[] = [];
    await compactThreadContext({
      ...baseRequest,
      onFailureWithComposerError: (message: string) => compactFailures.push(message),
      startTurn: async () => AsyncResult.failure(Cause.fail(new Error("Provider is still busy."))),
    });
    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]?.message).toBe(
      "Failed to send message.",
    );
    expect(compactFailures).toEqual(["Provider is still busy."]);
  });
});
