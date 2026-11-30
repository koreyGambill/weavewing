import {
  EnvironmentId,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import { threadComposerErrorsAtom } from "../../state/thread-composer-error";
import { canCompactThreadContext, compactThreadContext } from "./manual-compaction";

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
  hasCompactableConversation: true,
  provider: provider(),
  projectCwd: "/workspace/project",
  modelUnavailable: false,
  working: false,
  awaitingUser: false,
  queuedMessageCount: 0,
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
    ["nothing to compact", { hasCompactableConversation: false }],
    ["no selected provider", { provider: undefined }],
    ["provider without /compact", { provider: provider({ slashCommands: [] }) }],
    ["disabled provider", { provider: provider({ enabled: false }) }],
    ["unavailable provider", { provider: provider({ availability: "unavailable" }) }],
    ["unavailable model", { modelUnavailable: true }],
    ["agent working", { working: true }],
    ["question or approval waiting", { awaitingUser: true }],
    ["unsent queued message", { queuedMessageCount: 1 }],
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

  afterEach(() => {
    appAtomRegistry.set(threadComposerErrorsAtom, {});
  });

  it("sends /compact alone as a command turn with the selected model", async () => {
    const requests: unknown[] = [];
    await compactThreadContext({
      thread,
      modelSelection,
      messageId: MessageId.make("message-a"),
      createdAt: "2026-11-30T00:00:00.000Z",
      startTurn: async (request) => {
        requests.push(request);
        return AsyncResult.success(undefined);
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
          createdAt: "2026-11-30T00:00:00.000Z",
        },
      },
    ]);
    expect(appAtomRegistry.get(threadComposerErrorsAtom)).toEqual({});
  });

  it("sends once when tapped again before the first send settles", async () => {
    let calls = 0;
    let settle: () => void = () => {};
    const startTurn = () => {
      calls += 1;
      return new Promise<ReturnType<typeof AsyncResult.success<undefined>>>((resolve) => {
        settle = () => resolve(AsyncResult.success(undefined));
      });
    };
    const send = () =>
      compactThreadContext({
        thread,
        modelSelection,
        messageId: MessageId.make(`message-${calls}`),
        createdAt: "2026-11-30T00:00:00.000Z",
        startTurn,
      });

    const first = send();
    await send();
    settle();
    await first;
    expect(calls).toBe(1);

    const again = send();
    settle();
    await again;
    expect(calls).toBe(2);
  });

  it("reports a rejected send as the thread's composer error", async () => {
    await compactThreadContext({
      thread,
      modelSelection,
      messageId: MessageId.make("message-a"),
      createdAt: "2026-11-30T00:00:00.000Z",
      startTurn: async () => AsyncResult.failure(Cause.fail(new Error("Provider is busy."))),
    });

    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]?.message).toBe(
      "Provider is busy.",
    );
  });
});
