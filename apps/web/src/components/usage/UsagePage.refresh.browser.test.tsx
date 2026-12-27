import {
  AuthDiagnosticsReadScope,
  AuthStandardClientScopes,
  ThreadId,
  USAGE_CONTRACT_VERSION,
  WS_METHODS,
  type AppSpend,
  type AppSpendInput,
  type ThreadCost,
  type UsageDay,
  type UsagePricing,
  type UsageSummary,
  type UsageSummaryInput,
} from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import {
  ENVIRONMENT_ID,
  answerRpc,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { mountApp } from "../ToolSidebar.testkit";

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

const PREFERENCES_KEY = "weave:usage-page-preferences:v1";
const TOKENS = 1_000;

/** A server whose saved price list has no price until its fetch succeeds. */
function pricedServer() {
  let hasPrice = false;
  let finishFetch = (_arrived: boolean) => {};
  const fetched = new Promise<boolean>((resolve) => {
    finishFetch = resolve;
  });
  let answerSpend = () => {};
  const spendAnswered = new Promise<void>((resolve) => {
    answerSpend = resolve;
  });
  const stack = new DisposableStack();
  const pricing = (): UsagePricing => ({
    status: hasPrice ? "fresh" : "cached",
    source: "test",
    fetchedAt: null,
    knownModels: 1,
  });
  stack.use(
    answerRpc(WS_METHODS.serverRefreshUsageRates, () =>
      Effect.promise(() => fetched).pipe(
        Effect.map((arrived) => {
          hasPrice = arrived;
          return pricing();
        }),
      ),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.serverGetUsageSummary, (input: UsageSummaryInput) =>
      Effect.sync((): UsageSummary => ({
        contractVersion: USAGE_CONTRACT_VERSION,
        readAt: "2026-12-11T00:00:00.000Z",
        timeZone: input.timeZone,
        sinceDay: input.sinceDay,
        untilDay: input.untilDay,
        buckets: [
          {
            day: input.untilDay as UsageDay,
            provider: "codex",
            model: "orbit-1",
            totals: {
              uncachedInputTokens: TOKENS,
              cachedInputTokens: 0,
              cacheCreationTokens: 0,
              outputTokens: 0,
              reasoningTokens: 0,
            },
            costUsd: hasPrice ? 7 : 0,
            cacheSavingsUsd: 0,
            costSource: hasPrice ? "modelPriced" : "unpriced",
            records: 1,
            unpricedRecords: hasPrice ? 0 : 1,
            sessions: 1,
          },
        ],
        sources: [
          {
            fingerprint: {
              hostId: "host",
              provider: "codex",
              resolvedHomePath: "/home/codex",
              volumeId: "volume",
            },
            status: "ok",
            scannedFiles: 1,
            skippedFiles: 0,
            malformedRecords: 0,
            distinctSessions: 1,
            message: null,
          },
        ],
        pricing: pricing(),
        scanDurationMs: 1,
      })),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.serverGetAppSpend, (input: AppSpendInput) =>
      Effect.gen(function* () {
        if (hasPrice) yield* Effect.promise(() => spendAnswered);
        return {
          days: [
            {
              provider: "codex",
              day: input.untilDay,
              costUsd: hasPrice ? 5 : null,
              tokens: TOKENS,
              unpricedTokens: hasPrice ? 0 : TOKENS,
            },
          ],
        } satisfies AppSpend;
      }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.serverGetThreadCost, () =>
      Effect.sync((): ThreadCost => ({
        instances: [
          {
            providerInstanceId: "codex" as never,
            tokens: TOKENS,
            costUsd: hasPrice ? 3 : null,
            unpricedTokens: hasPrice ? 0 : TOKENS,
            otherTokens: 0,
            otherCostUsdEstimate: null,
          },
        ],
      })),
    ),
  );
  return {
    finishFetch: (arrived: boolean) => finishFetch(arrived),
    answerSpend: () => answerSpend(),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

async function openCost() {
  // The app's cache outlives a test: drop the last one's prices and what its Refresh found.
  appAtomRegistry.update(serverEnvironment.usagePriceRefreshAtom(ENVIRONMENT_ID), ({ count }) => ({
    count: count + 1,
    failed: false,
  }));
  localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ metric: "cost", windowDays: 30 }));
  const { stack } = await mountApp(
    [threadWithHistory("usage-refresh", 1)],
    1440,
    "/usage",
    undefined,
    [...AuthStandardClientScopes, AuthDiagnosticsReadScope],
  );
  stack.defer(() => localStorage.removeItem(PREFERENCES_KEY));
  const spend = page.getByRole("region", { name: "Spend through this app" });
  await expect.element(spend.getByText("Unpriced", { exact: true })).toBeVisible();
  return { stack, spend };
}

it("brings new prices to every sum with one Refresh, and shows the old ones as loading", async () => {
  using server = pricedServer();
  const { stack, spend } = await openCost();
  await using _app = stack;
  const threadCost = serverEnvironment.threadCost({
    environmentId: ENVIRONMENT_ID,
    input: { threadId: ThreadId.make("usage-refresh") },
  });
  const threadPrice = () =>
    AsyncResult.getOrElse(appAtomRegistry.get(threadCost), () => null)?.instances[0]?.costUsd;
  stack.defer(appAtomRegistry.mount(threadCost));
  await expect.poll(threadPrice).toBeNull();
  // Another period, read before the prices arrive, must not come back with the old sums.
  await userEvent.click(page.getByRole("button", { name: "7 days" }));
  await expect.element(spend.getByText("Unpriced", { exact: true })).toBeVisible();
  await expect.element(spend).toHaveAttribute("aria-busy", "false");
  await userEvent.click(page.getByRole("button", { name: "30 days" }));
  await expect.element(spend).toHaveAttribute("aria-busy", "false");

  await userEvent.click(page.getByRole("button", { name: "Refresh usage" }));
  await expect.element(spend).toHaveAttribute("aria-busy", "true");
  await expect.element(spend.getByText("Unpriced", { exact: true })).toBeVisible();

  server.finishFetch(true);
  await expect.element(page.getByText("$7.00", { exact: true }).first()).toBeVisible();
  // Its answer is slower than the rest of the page, so its old sums still read as loading.
  await expect.element(spend).toHaveAttribute("aria-busy", "true");

  server.answerSpend();
  await expect.element(spend.getByText("about $5.00", { exact: true })).toBeVisible();
  await expect.element(spend).toHaveAttribute("aria-busy", "false");
  expect(page.getByText(/Refresh updates the prices/).elements()).toHaveLength(0);
  expect(page.getByText(/could not be fetched/).elements()).toHaveLength(0);
  await expect.poll(threadPrice).toBe(3);

  await userEvent.click(page.getByRole("button", { name: "7 days" }));
  await expect.element(spend).toHaveAttribute("aria-busy", "false");
  await expect.element(spend.getByText("about $5.00", { exact: true })).toBeVisible();
  await expect.element(page.getByText("$7.00", { exact: true }).first()).toBeVisible();
});

it("keeps the sums and says so when the price list cannot be fetched", async () => {
  using server = pricedServer();
  const { stack, spend } = await openCost();
  await using _app = stack;
  await userEvent.click(page.getByRole("button", { name: "Refresh usage" }));
  server.finishFetch(false);
  await expect.element(page.getByText(/price list could not be fetched/)).toBeVisible();
  await expect.element(spend.getByText("Unpriced", { exact: true })).toBeVisible();
  await expect.element(spend).toHaveAttribute("aria-busy", "false");
});
