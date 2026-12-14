import { createMemoryHistory } from "@tanstack/react-router";
import {
  WS_METHODS,
  type Decision,
  type DecisionConfirmInput,
  type DecisionOverview,
  type ThreadId,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { AppRoot } from "../../AppRoot";
import "../../index.css";
import "../ChatView";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { getRouter } from "../../router";
import { useToolSidebarStore } from "../../toolSidebarStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  emitThreadShell,
  installFakeEnvironment,
  runningRun,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../../test/render";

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

const TEXT = "Benchmarks run on the shared runner, never on a laptop.";

const awaitingDecision = (threadId: ThreadId, id: string): Decision => ({
  id,
  text: TEXT,
  scope: { kind: "thread" },
  expiry: { kind: "replaced" },
  source: { threadId },
  state: "awaiting",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
});

async function mountThread(thread: ReturnType<typeof threadWithHistory>) {
  await using stack = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(1280, 800);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  stack.use(installFakeEnvironment([thread]));
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot supplies its router.
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));
  return { stack: stack.move(), screen };
}

it("opens a decision from Waiting on its focused card, and drops it from both once confirmed", async () => {
  // The decision was recorded in history the chat has not loaded, so no card shows it.
  const thread = threadWithHistory("pending-decision", 1);
  let d3 = awaitingDecision(thread.id, "D-3");
  const scopes = [{ scope: { kind: "thread" as const }, threadCount: 1 }];
  const overview = (): DecisionOverview => ({
    inForce: d3.state === "confirmed" ? [d3] : [],
    awaiting: d3.state === "awaiting" ? [d3.id] : [],
    scopes,
    sources: [],
    newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: [] },
  });
  const confirms: DecisionConfirmInput[] = [];
  using _list = answerRpc(WS_METHODS.decisionsList, () =>
    Effect.sync(() => ({ decisions: [d3], scopes, replaced: [] })),
  );
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () => Effect.sync(overview));
  using _history = answerRpc(WS_METHODS.decisionsHistory, () =>
    Effect.sync(() => ({ decisions: [d3], sources: [], next: null })),
  );
  using _confirm = answerRpc(WS_METHODS.decisionsConfirm, (input: DecisionConfirmInput) =>
    Effect.sync(() => {
      confirms.push(input);
      d3 = { ...d3, state: "confirmed", updatedAt: "2026-12-13T00:00:00.000Z" };
      return d3;
    }),
  );
  const { stack, screen } = await mountThread(thread);
  await using _app = stack;

  await screen
    .getByRole("button", { name: "Show Waiting in this thread: 1 decision to confirm" })
    .click();
  await screen.getByRole("button", { name: `Confirm D-3 in Decisions: ${TEXT}` }).click();

  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const card = panel.getByRole("region", { name: "D-3: decision awaiting your confirmation" });
  await expect.element(card).toBeVisible();
  expect(document.activeElement).toBe(card.element().parentElement);

  await card.getByRole("button", { name: "Confirm" }).click();
  expect(confirms).toEqual([
    { id: "D-3", scope: { kind: "thread" }, expiry: { kind: "replaced" } },
  ]);
  await expect
    .element(screen.getByRole("button", { name: /^(Show|Hide) Waiting in this thread:/ }))
    .not.toBeInTheDocument();
  await expect.element(card).not.toBeInTheDocument();
  await expect.element(panel.getByRole("listitem", { name: "D-3, in force" })).toBeVisible();

  // Nothing still asks for D-3: History stays open, and no card takes focus.
  // The side panel is narrower than the tab row, so its views are a menu.
  await panel.getByRole("button", { name: /^Decisions views:/ }).click();
  await page.getByRole("menuitemradio", { name: "History" }).click();
  await expect
    .element(panel.getByRole("button", { name: "Decisions views: History" }))
    .toBeVisible();
  expect(panel.element().querySelector("[tabindex='-1']:focus")).toBeNull();
});

it("reads a chat's decisions when it opens and when its run changes, never on a timer", async () => {
  const thread = threadWithHistory("decision-reads", 1);
  let decisions = [awaitingDecision(thread.id, "D-3")];
  let reads = 0;
  using _list = answerRpc(WS_METHODS.decisionsList, () =>
    Effect.sync(() => {
      reads += 1;
      return { decisions, scopes: [], replaced: [] };
    }),
  );
  const { stack, screen } = await mountThread(thread);
  await using _app = stack;
  await expect
    .element(
      screen.getByRole("button", { name: "Show Waiting in this thread: 1 decision to confirm" }),
    )
    .toBeVisible();

  // The agent records another decision in a new turn.
  decisions = [...decisions, awaitingDecision(thread.id, "D-4")];
  await emitThreadShell(threadWithHistory("decision-reads", 2));
  await expect
    .element(
      screen.getByRole("button", { name: "Show Waiting in this thread: 2 decisions to confirm" }),
    )
    .toBeVisible();

  const settled = reads;
  using _timers = fakeTimers();
  await act(() => vi.advanceTimersByTime(60_000));
  expect(reads).toBe(settled);
});

it("focuses the decision picked in Waiting while the Decisions panel is already open", async () => {
  const thread = threadWithHistory("open-panel-decision", 1);
  const decisions = [awaitingDecision(thread.id, "D-3"), awaitingDecision(thread.id, "D-4")];
  const scopes = [{ scope: { kind: "thread" as const }, threadCount: 1 }];
  using _list = answerRpc(WS_METHODS.decisionsList, () =>
    Effect.sync(() => ({ decisions, scopes, replaced: [] })),
  );
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.sync((): DecisionOverview => ({
      inForce: [],
      awaiting: ["D-3", "D-4"],
      scopes,
      sources: [],
      newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: [] },
    })),
  );
  const { stack, screen } = await mountThread(thread);
  await using _app = stack;

  await screen
    .getByRole("button", { name: "Show Waiting in this thread: 2 decisions to confirm" })
    .click();
  await screen.getByRole("button", { name: /^Confirm D-3 in Decisions/ }).click();
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect
    .element(panel.getByRole("region", { name: "D-3: decision awaiting your confirmation" }))
    .toBeVisible();

  await screen.getByRole("button", { name: /^Confirm D-4 in Decisions/ }).click();
  const d4 = panel.getByRole("region", { name: "D-4: decision awaiting your confirmation" });
  await expect.element(d4).toBeVisible();
  expect(document.activeElement).toBe(d4.element().parentElement);
});

it("reads an open run's decisions at most once per tick however often its shell updates", async () => {
  const idle = threadWithHistory("decision-burst", 1);
  const running = {
    ...idle,
    runs: [...idle.runs, runningRun(idle.id, "decision-burst-run-1", 2, "decision-burst-user-1")],
  };
  let reads = 0;
  using _list = answerRpc(WS_METHODS.decisionsList, () =>
    Effect.sync(() => {
      reads += 1;
      return { decisions: [awaitingDecision(idle.id, "D-3")], scopes: [], replaced: [] };
    }),
  );
  const { stack, screen } = await mountThread(running);
  await using _app = stack;
  await expect
    .element(
      screen.getByRole("button", { name: "Show Waiting in this thread: 1 decision to confirm" }),
    )
    .toBeVisible();

  const before = reads;
  // The open run streams: its shell updates five times without a new run.
  for (const step of [1, 2, 3, 4, 5]) {
    const title = `Thread decision-burst, update ${step}`;
    await emitThreadShell({ ...running, title });
    await expect.element(screen.getByText(title).first()).toBeVisible();
  }
  // At most the 5-second tick may land during the burst, never one read per update.
  expect(reads - before).toBeLessThanOrEqual(1);
});
