// Loads first: React only reports its commits to a hook that exists before react-dom does.
import { quiet, startCounting, stopCounting } from "../../../test/renderCounter";
import "~/index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { NodeId, TurnItemId, type RunId, type ThreadId } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  assistantItem,
  emitThreadEvent,
  installFakeEnvironment,
  runningRun,
  threadWithHistory,
  userItem,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
// Named so the landing gate runs this test when one of them changes: too many tests hang on
// ChatView, which they reach the page through, for the gate to follow it.
import "./MessagesTimeline";
import "./useTimelineRewind";
import "./useTimelineRows";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const TURNS = 3;
const TOOL_STEPS = 2;

/** A tool call in the running turn: the node and the row the server sends for each change of it. */
function toolStep(threadId: ThreadId, runId: RunId, step: number, status: "running" | "completed") {
  const at = DateTime.makeUnsafe("2026-03-18T09:00:00.000Z");
  const nodeId = NodeId.make(`${runId}-tool-${step}`);
  const shared = {
    threadId,
    runId,
    status,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    startedAt: at,
    completedAt: status === "completed" ? at : null,
  };
  return [
    {
      type: "node.updated",
      payload: {
        ...shared,
        id: nodeId,
        parentNodeId: null,
        rootNodeId: nodeId,
        kind: "tool_call",
        countsForRun: false,
        runtimeRequestId: null,
        checkpointScopeId: null,
      },
    },
    {
      type: "turn-item.updated",
      payload: {
        ...shared,
        id: TurnItemId.make(nodeId),
        nodeId,
        parentItemId: null,
        ordinal: TURNS * 2 + 1 + step,
        title: null,
        updatedAt: at,
        type: "command_execution",
        input: `ls ${step}`,
      },
    },
  ] satisfies ReadonlyArray<Parameters<typeof emitThreadEvent>[1]>;
}

it("tool steps of the running turn redraw no older message", async () => {
  const thread = threadWithHistory("thread-tools", TURNS);
  using _environment = installFakeEnvironment([thread], { rewindToReply: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(
    <div style={{ height: 800 }}>
      <AppRoot router={router} />
    </div>,
    { router: false },
  );
  await expect.element(page.getByText(`Answer ${TURNS - 1} for ${thread.id}.`)).toBeVisible();
  const live = runningRun(thread.id, "live-run", TURNS + 1, "live-user");
  await act(async () => {
    await emitThreadEvent(thread.id, { type: "run.created", payload: live });
    await emitThreadEvent(thread.id, {
      type: "turn-item.updated",
      payload: userItem(thread.id, live.id, "live-user", TURNS * 2, "Continue"),
    });
  });
  await expect.element(page.getByText("Continue", { exact: true })).toBeVisible();
  await quiet();

  startCounting();
  for (let step = 0; step < TOOL_STEPS; step++)
    for (const status of ["running", "completed"] as const)
      for (const event of toolStep(thread.id, live.id, step, status))
        await act(() => emitThreadEvent(thread.id, event));
  await quiet();
  const { components } = stopCounting();

  // The timeline takes in every step; the messages above it keep their render.
  expect(components.ConversationTimeline).toBeGreaterThanOrEqual(TOOL_STEPS);
  expect(components.UserTimelineRow).toBeUndefined();
  expect(components.AssistantTimelineRow).toBeUndefined();
});

it("a streamed word redraws the reply it belongs to and no other row", async () => {
  const turns = 12;
  const thread = threadWithHistory("thread-words", turns);
  using _environment = installFakeEnvironment([thread], { rewindToReply: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(
    <div style={{ height: 800 }}>
      <AppRoot router={router} />
    </div>,
    { router: false },
  );
  await expect.element(page.getByText(`Answer ${turns - 1} for ${thread.id}.`)).toBeVisible();
  const live = runningRun(thread.id, "live-run", turns + 1, "live-user");
  await act(async () => {
    await emitThreadEvent(thread.id, { type: "run.created", payload: live });
    await emitThreadEvent(thread.id, {
      type: "turn-item.updated",
      payload: userItem(thread.id, live.id, "live-user", turns * 2, "Continue"),
    });
  });
  await expect.element(page.getByText("Continue", { exact: true })).toBeVisible();
  await quiet();

  const reply = (text: string) =>
    act(() =>
      emitThreadEvent(thread.id, {
        type: "turn-item.updated",
        payload: assistantItem(thread.id, live.id, "live-reply", turns * 2 + 1, text, true),
      }),
    );
  await reply("The totals");
  await expect.element(page.getByText("The totals")).toBeVisible();
  await quiet();

  startCounting();
  const words = ["differ", "in", "the", "last", "column"];
  let text = "The totals";
  for (const word of words) await reply((text += ` ${word}`));
  await quiet();
  const { components } = stopCounting();

  expect(components.AssistantTimelineRow).toBe(words.length);
  expect(components.UserTimelineRow).toBeUndefined();
  expect(components.TurnLiveLineFrame).toBeUndefined();
});
