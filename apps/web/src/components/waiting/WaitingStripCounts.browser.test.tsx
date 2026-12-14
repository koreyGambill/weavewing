import { createMemoryHistory } from "@tanstack/react-router";
import { type DecisionList, WS_METHODS } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useToolSidebarStore } from "../../toolSidebarStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  emitThreadShell,
  installFakeEnvironment,
  setFakeServerSettings,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const NO_DECISIONS: DecisionList = { decisions: [], scopes: [], replaced: [] };
const question = (ref: string) => ({
  kind: "question" as const,
  ref,
  key: ref,
  title: `Question ${ref}`,
  state: "open" as const,
});

// Here: one question and one decision. Elsewhere: three items in one thread, and a decision and a
// record proposal in another, for seven in every thread.
const current: FakeThread = {
  ...threadWithHistory("strip-current", 1),
  title: "Current thread",
  shell: {
    waitingCounts: { question: 1, task: 0, live: 1, liveQuestions: 1 },
    waiting: [question("Q1")],
    pendingDecisionCount: 1,
  },
};
const busy: FakeThread = {
  ...threadWithHistory("strip-busy", 1),
  title: "Busy thread",
  shell: {
    waitingCounts: { question: 2, task: 1, live: 3, liveQuestions: 2 },
    waiting: [question("Q4"), question("Q5"), { ...question("T1"), kind: "task" }],
  },
};
const deciding: FakeThread = {
  ...threadWithHistory("strip-deciding", 1),
  title: "Deciding thread",
  shell: { pendingDecisionCount: 1, recordDraftCount: 1 },
};

async function mountStrip() {
  setFakeServerSettings({ waitingCardsEnabled: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useToolSidebarStore.setState({ open: false, pinned: false, locked: null, maximized: false });
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${current.id}`] }),
  );
  await router.load();
  return render(<AppRoot router={router} />, { router: false });
}

it("counts what waits here and in every thread, and opens each count's own list", async () => {
  using _environment = installFakeEnvironment([current, busy, deciding]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountStrip();

  const here = page.getByRole("button", {
    name: "Show Waiting in this thread: 1 question, 1 decision to confirm",
  });
  const everywhere = page.getByRole("button", {
    name: "Show Waiting in all threads: 7 waiting in 3 threads",
  });
  await expect.element(here).toHaveTextContent("This thread2");
  await expect.element(everywhere).toHaveTextContent("All threads7");

  await everywhere.click();
  const all = page.getByRole("button", {
    name: "Hide Waiting in all threads: 7 waiting in 3 threads",
  });
  await expect.element(all).toHaveAttribute("aria-expanded", "true");
  await expect
    .element(
      page.getByRole("button", {
        name: "Deciding thread: 1 decision to confirm, 1 record proposal to review",
      }),
    )
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Busy thread: 2 questions, 1 task" }))
    .toBeVisible();

  await here.click();
  await expect.element(all).not.toBeInTheDocument();
  await expect.element(page.getByRole("group", { name: "Waiting" })).toBeVisible();
  // The decisions list has not named it, so the row says where it waits.
  await expect
    .element(page.getByRole("button", { name: "1 decision to confirm in Decisions" }))
    .toBeVisible();
});

it("keeps both Waiting controls visible and focusable in a narrow composer", async () => {
  using _environment = installFakeEnvironment([current, busy, deciding]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountStrip();
  await page.viewport(320, 760);
  const all = page.getByRole("button", { name: /^Show Waiting in all threads/ });
  await expect.element(all).toBeVisible();
  await vi.waitFor(() => {
    const button = all.element();
    expect(button.closest(".truncate")).toBeNull();
    expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
  });
  await all.click();
  await expect
    .element(page.getByRole("button", { name: /^Hide Waiting in all threads/ }))
    .toBeVisible();
});

it("stays with zero here while other threads still wait", async () => {
  using _environment = installFakeEnvironment([current, busy, deciding]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountStrip();
  await expect
    .element(page.getByRole("button", { name: /^Show Waiting in all threads: 7/ }))
    .toBeVisible();

  await emitThreadShell({ ...current, shell: {} });
  const here = page.getByRole("button", { name: /^Show Waiting in this thread/ });
  await expect.element(here).toHaveTextContent("This thread0");
  await expect
    .element(
      page.getByRole("button", { name: "Show Waiting in all threads: 5 waiting in 2 threads" }),
    )
    .toBeVisible();
  await here.click();
  await expect.element(page.getByText("Nothing in this thread waits on you.")).toBeVisible();
});

it("opens record proposals in Decisions, from this thread's list and from every thread's", async () => {
  const proposing: FakeThread = {
    ...current,
    shell: { ...current.shell, recordDraftCount: 1 },
  };
  using _environment = installFakeEnvironment([proposing, busy, deciding]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountStrip();
  const panel = page.getByRole("complementary", { name: "Side panel" });

  await page.getByRole("button", { name: /^Show Waiting in this thread/ }).click();
  await page.getByRole("button", { name: "1 record proposal to review in Decisions" }).click();
  await expect.element(panel.getByRole("group", { name: "Decisions controls" })).toBeVisible();

  await act(() => useToolSidebarStore.getState().dispatch({ type: "close" }));
  await page.getByRole("button", { name: /^Show Waiting in all threads/ }).click();
  await page
    .getByRole("button", {
      name: "Deciding thread: 1 decision to confirm, 1 record proposal to review",
    })
    .click();
  await expect.element(panel.getByRole("group", { name: "Decisions controls" })).toBeVisible();
});
