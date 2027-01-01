import { createMemoryHistory } from "@tanstack/react-router";
import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform would count against the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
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

/** A new chat whose only turn failed before the agent answered. */
function failedThread(name: string, message: string, code: string) {
  const thread = threadWithHistory(name, 1);
  const run = thread.runs[0]!;
  const question = thread.items[0]!;
  const failure = { class: "validation_error" as const, message, code, retryable: true };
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
    title: "Failed",
    startedAt: question.startedAt,
    completedAt: question.completedAt,
    updatedAt: question.updatedAt,
    type: "error",
    failure,
  };
  return {
    ...thread,
    runs: [
      {
        ...run,
        status: "failed" as const,
        workspacePreparation: { type: "worktree" as const, baseRef: "main" },
      },
    ],
    items: [question, error],
    shell: {
      status: "failed" as const,
      lastError: message,
      lastErrorClass: failure.class,
      lastErrorCode: code,
    },
  };
}

it.each([
  {
    name: "a failed worktree setup only on its card with Retry",
    message: "The server restarted while the workspace was being prepared.",
    code: ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
    retries: 1,
    banners: 0,
  },
  {
    name: "any other error only in its row while the chat is at its end",
    message: "The agent refused the request.",
    code: "refused",
    retries: 0,
    banners: 0,
  },
])("shows $name", async ({ message, code, retries, banners }) => {
  const thread = failedThread("thread-failed", message, code);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  await expect.element(page.getByText("thread-failed: question 0").first()).toBeVisible();
  await expect.poll(() => document.querySelectorAll('[data-v2-item-type="error"]').length).toBe(1);
  await expect
    .poll(() => page.getByRole("button", { name: "Retry", exact: true }).elements().length)
    .toBe(retries);
  await expect
    .poll(() => page.getByRole("button", { name: "Dismiss error" }).elements().length)
    .toBe(banners);
});
