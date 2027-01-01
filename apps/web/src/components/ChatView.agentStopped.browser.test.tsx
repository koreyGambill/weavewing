import { createMemoryHistory } from "@tanstack/react-router";
import { ProviderInstanceId, TurnItemId, type OrchestrationV2TurnItem } from "@weave/contracts";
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

it("names the title on top, then the sign-in its check finds, and opens the agent's settings", async () => {
  const thread = threadWithHistory("thread-stopped", 1, {
    instanceId: ProviderInstanceId.make(CLAUDE_PROVIDER.instanceId),
    model: "claude-opus-4-6",
  });
  const run = thread.runs[0]!;
  const question = thread.items[0]!;
  const failedAt = question.updatedAt;
  const error: OrchestrationV2TurnItem = {
    id: TurnItemId.make("thread-stopped-error"),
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
  const claude = {
    ...CLAUDE_PROVIDER,
    displayName: "Claude",
    checkedAt: new Date(failedAt.epochMilliseconds - 1_000).toISOString(),
  };
  using _environment = installFakeEnvironment(
    [
      {
        ...thread,
        runs: [{ ...run, status: "failed" as const }],
        items: [question, error],
        shell: {
          status: "failed" as const,
          lastError: TITLE,
          lastErrorClass: "provider_error" as const,
          lastErrorCode: null,
        },
      },
    ],
    { providers: [claude] },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  await expect.element(page.getByText(ADVICE), { timeout: 3000 }).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Check Claude" }), { timeout: 2000 })
    .toBeVisible();
  // The row and the notice on top share the title; only the row gives the advice.
  await expect.element(page.getByRole("alert").getByText(TITLE), { timeout: 2000 }).toBeVisible();
  expect(page.getByText(ADVICE).elements()).toHaveLength(1);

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
