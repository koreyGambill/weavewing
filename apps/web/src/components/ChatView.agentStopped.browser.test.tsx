import "~/index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  CheckpointId,
  CheckpointScopeId,
  ProviderInstanceId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// These routes load lazily, and their first transform would count against the test's timeout.
import "~/components/ChatView";
import "~/routes/_chat.settings.providers";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  CLAUDE_PROVIDER,
  installFakeEnvironment,
  setFakeProviders,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const TITLE = "Claude stopped without saying why";
const ADVICE = 'Send "continue" to go on. If it stops again, check Claude in Settings.';

/** A thread whose last turn failed without a reason; `after` follows the failure's row. */
function stoppedThread(
  name: string,
  turns: number,
  after: (error: OrchestrationV2TurnItem) => ReadonlyArray<OrchestrationV2TurnItem> = () => [],
) {
  const thread = threadWithHistory(name, turns, {
    instanceId: ProviderInstanceId.make(CLAUDE_PROVIDER.instanceId),
    model: "claude-opus-4-6",
  });
  const run = thread.runs.at(-1)!;
  const question = thread.items.at(-2)!;
  const failedAt = question.updatedAt;
  const error: OrchestrationV2TurnItem = {
    id: TurnItemId.make(`${name}-error`),
    threadId: thread.id,
    runId: run.id,
    nodeId: question.nodeId,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: question.ordinal + 1,
    status: "failed",
    title: TITLE,
    startedAt: failedAt,
    completedAt: failedAt,
    updatedAt: failedAt,
    type: "error",
    failure: {
      class: "provider_error",
      message: ADVICE,
      code: null,
      retryable: null,
      unexplained: {
        saw: "stopped",
        agentHasMessage: true,
        agentInstanceId: ProviderInstanceId.make(CLAUDE_PROVIDER.instanceId),
      },
    },
  };
  const failed: FakeThread = {
    ...thread,
    runs: [...thread.runs.slice(0, -1), { ...run, status: "failed" }],
    items: [...thread.items.slice(0, -1), error, ...after(error)],
    shell: {
      status: "failed",
      lastError: TITLE,
      lastErrorClass: "provider_error",
      lastErrorCode: null,
    },
  };
  return { thread: failed, failedAt };
}

async function openThread(thread: FakeThread) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  return { router, app: await render(<AppRoot router={router} />, { router: false }) };
}

/** The notice on top; the row with the same words is no alert. */
const notice = () => page.getByRole("alert").getByText(TITLE);

it("gives the advice in the row alone, then the sign-in its check finds, and opens the agent's settings", async () => {
  const { thread, failedAt } = stoppedThread("thread-stopped", 1);
  const claude = {
    ...CLAUDE_PROVIDER,
    displayName: "Claude",
    checkedAt: new Date(failedAt.epochMilliseconds - 1_000).toISOString(),
  };
  using _environment = installFakeEnvironment([thread], { providers: [claude] });
  const { router, app } = await openThread(thread);
  await using _app = app;

  await expect.element(page.getByText(ADVICE), { timeout: 3000 }).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Check Claude" }), { timeout: 2000 })
    .toBeVisible();
  expect(notice().elements()).toHaveLength(0);

  const signOut = (checkedAfter: number) =>
    setFakeProviders([
      {
        ...claude,
        status: "error",
        auth: { status: "unauthenticated" },
        checkedAt: new Date(failedAt.epochMilliseconds + checkedAfter).toISOString(),
      },
    ]);
  // A check from before the failure does not change the row, so the banner has to say it.
  const banner = page.getByText("Claude is unauthenticated");
  signOut(-500);
  await expect.element(banner).toBeVisible();
  signOut(5_000);
  await expect
    .element(page.getByText('Claude is signed out now. Sign in, then send "continue".'))
    .toBeVisible();
  // The row says it all, so the banner would only cover it.
  await expect.element(banner).not.toBeInTheDocument();
  await page
    .elementLocator(document.querySelector('[data-v2-item-type="error"]')!)
    .getByRole("button", { name: "Sign in to Claude" })
    .click();
  await expect.poll(() => router.state.location.pathname).toBe("/settings/providers");
  expect(router.state.location.search).toMatchObject({ instanceId: CLAUDE_PROVIDER.instanceId });
});

it("shows the notice only while the reader is away from the failure at the end", async () => {
  const { thread } = stoppedThread("thread-long", 12, (error) => [
    {
      ...error,
      id: TurnItemId.make("thread-long-checkpoint"),
      ordinal: error.ordinal + 1,
      status: "completed",
      title: null,
      type: "checkpoint",
      checkpointId: CheckpointId.make("thread-long-checkpoint"),
      scopeId: CheckpointScopeId.make("thread-long-scope"),
      files: [],
    } as OrchestrationV2TurnItem,
  ]);
  let appeared = 0;
  const watch = new MutationObserver((changes) => {
    for (const { addedNodes } of changes)
      for (const node of addedNodes)
        if (node instanceof Element && node.closest(".chat-banner-lane") && node.textContent)
          appeared += 1;
  });
  watch.observe(document.body, { childList: true, subtree: true });
  using _environment = installFakeEnvironment([thread]);
  await using _app = (await openThread(thread)).app;
  await expect.element(page.getByText(ADVICE)).toBeInViewport();
  const scroller = document.querySelector(".messages-timeline-scroll")!;
  const scroll = (deltaY: number) => {
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
    scroller.scrollTop += deltaY;
  };
  const toEnd = page.getByRole("button", { name: /^Scroll to end/ });
  expect(appeared).toBe(0);

  scroll(-400);
  await expect.element(toEnd).toBeEnabled();
  await expect.element(notice()).toBeVisible();
  expect(appeared).toBe(1);
  scroll(1_000);
  await expect.element(notice()).not.toBeInTheDocument();
  await expect.element(toEnd).toBeDisabled();
  watch.disconnect();
});

it("keeps the notice when another row follows the failure", async () => {
  const { thread } = stoppedThread("thread-followed", 1, (error) => [
    {
      ...error,
      id: TurnItemId.make("thread-followed-note"),
      ordinal: error.ordinal + 1,
      status: "completed",
      title: null,
      type: "reasoning",
      text: "A helper was still reading.",
      streaming: false,
    } as OrchestrationV2TurnItem,
  ]);
  using _environment = installFakeEnvironment([thread]);
  await using _app = (await openThread(thread)).app;
  await expect.element(page.getByText(ADVICE)).toBeVisible();
  await expect.element(notice()).toBeVisible();
});
