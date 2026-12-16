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
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { openDecisionInPanel } from "./decisionReveal";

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

const threadRef = (thread: { readonly id: ThreadId }) => ({
  environmentId: ENVIRONMENT_ID,
  threadId: thread.id,
});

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

it("opens a linked decision on its focused card in Context's Instructions, and drops it once confirmed", async () => {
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

  await expect.element(screen.getByText(thread.title).first()).toBeVisible();
  // Routine prompts no longer surface it; a link to the decision still opens it.
  expect(screen.getByRole("button", { name: /^Decisions/ }).query()).toBeNull();
  act(() => openDecisionInPanel(threadRef(thread), "D-3"));

  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const card = panel.getByRole("region", { name: "D-3: decision awaiting your confirmation" });
  await expect.element(card).toBeVisible();
  expect(document.activeElement).toBe(card.element().parentElement);

  await card.getByRole("button", { name: "Confirm" }).click();
  expect(confirms).toEqual([
    { id: "D-3", scope: { kind: "thread" }, expiry: { kind: "replaced" } },
  ]);
  await expect.element(card).not.toBeInTheDocument();
  await expect.element(panel.getByRole("listitem", { name: "D-3, in force" })).toBeVisible();

  // Nothing still asks for D-3: History stays open, and no card takes focus.
  // The side panel is narrower than the tab row, so its views are a menu.
  await panel.getByRole("button", { name: /^Instructions views:/ }).click();
  await page.getByRole("menuitemradio", { name: "History" }).click();
  await expect
    .element(panel.getByRole("button", { name: "Instructions views: History" }))
    .toBeVisible();
  expect(panel.element().querySelector("[tabindex='-1']:focus")).toBeNull();
});

it("focuses a second linked decision while Instructions is already open", async () => {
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

  await expect.element(screen.getByText(thread.title).first()).toBeVisible();
  act(() => openDecisionInPanel(threadRef(thread), "D-3"));
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect
    .element(panel.getByRole("region", { name: "D-3: decision awaiting your confirmation" }))
    .toBeVisible();

  act(() => openDecisionInPanel(threadRef(thread), "D-4"));
  const d4 = panel.getByRole("region", { name: "D-4: decision awaiting your confirmation" });
  await expect.element(d4).toBeVisible();
  expect(document.activeElement).toBe(d4.element().parentElement);
});
