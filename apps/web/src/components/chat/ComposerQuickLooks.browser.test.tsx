import { createMemoryHistory } from "@tanstack/react-router";
import {
  NodeId,
  type OrchestrationV2Subagent,
  ScheduledTaskId,
  ThreadId,
  WS_METHODS,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { useRightPanelStore } from "../../rightPanelStore";
import { useToolSidebarStore } from "../../toolSidebarStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  answerStream,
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

const AT = DateTime.makeUnsafe("2026-12-09T11:00:00.000Z");

const agent = (
  thread: ThreadId,
  id: string,
  title: string,
  status: OrchestrationV2Subagent["status"],
): OrchestrationV2Subagent =>
  ({
    id: NodeId.make(id),
    threadId: thread,
    runId: null,
    parentNodeId: NodeId.make("root"),
    origin: "app_owned",
    createdBy: "agent",
    driver: "codex",
    providerInstanceId: "codex",
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: title,
    title,
    model: null,
    status,
    result: null,
    startedAt: AT,
    completedAt: status === "running" ? null : AT,
    updatedAt: AT,
  }) as OrchestrationV2Subagent;

async function mountApp(threadId: ThreadId) {
  setFakeServerSettings({ waitingCardsEnabled: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useToolSidebarStore.setState({ open: false, pinned: false, locked: null, maximized: false });
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
  );
  await router.load();
  return render(<AppRoot router={router} />, { router: false });
}

const area = (name: string) => page.getByRole("region", { name });

it("keeps failed agents in History and its outcome and search across closes", async () => {
  const base = threadWithHistory("quick-agents", 1);
  const thread: FakeThread = {
    ...base,
    subagents: [
      { ...agent(base.id, "lint", "Lint the change", "running"), prompt: "Inspect the patch." },
      agent(base.id, "build", "Build the app", "failed"),
      agent(base.id, "review", "Review the build", "completed"),
      agent(base.id, "docs", "Write the docs", "cancelled"),
    ],
  };
  using _environment = installFakeEnvironment([thread]);
  await using _app = await mountApp(thread.id);

  const agents = page.getByRole("button", { name: /^Agents:/ });
  await agents.click();
  const quickLook = area("Agents in this thread");
  await expect
    .element(quickLook.getByRole("tab", { name: /^Running\s*1$/ }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(quickLook.getByRole("tab", { name: /^History\s*3$/ })).toBeVisible();
  await vi.waitFor(() =>
    expect(quickLook.getByRole("list", { name: "Running agents" }).element().textContent).toMatch(
      /Lint the change\s*Working/,
    ),
  );

  const row = quickLook.getByRole("button", { name: /Lint the change/ });
  await expect.element(row).toBeVisible();
  await row.click();
  await expect.element(quickLook.getByText("Inspect the patch.")).toBeVisible();
  await row.click();
  await expect.element(quickLook.getByText("Inspect the patch.")).not.toBeInTheDocument();

  await quickLook.getByRole("tab", { name: /^History/ }).click();
  const history = quickLook.getByRole("list", { name: "Agent history" });
  // Each outcome is named beside its icon, not shown by color alone.
  await vi.waitFor(() => expect(history.element().textContent).toMatch(/Build the app\s*Failed/));
  await vi.waitFor(() => expect(history.element().textContent).toMatch(/Write the docs\s*Stopped/));

  await quickLook.getByRole("button", { name: "Outcome: All" }).click();
  await page.getByRole("menuitemradio", { name: "Failed" }).click();
  await quickLook.getByRole("searchbox", { name: "Search agent history" }).fill("build");
  await expect.element(history.getByText("Build the app")).toBeVisible();
  await expect.element(history.getByText("Review the build")).not.toBeInTheDocument();

  await quickLook.getByRole("button", { name: "Close Agents" }).click();
  await expect.element(quickLook).not.toBeInTheDocument();
  await agents.click();
  await area("Agents in this thread")
    .getByRole("tab", { name: /^History/ })
    .click();
  const reopened = area("Agents in this thread");
  await expect.element(reopened.getByRole("button", { name: "Outcome: Failed" })).toBeVisible();
  await expect
    .element(reopened.getByRole("searchbox", { name: "Search agent history" }))
    .toHaveValue("build");
  await vi.waitFor(() =>
    expect(reopened.getByRole("list", { name: "Agent history" }).element().textContent).toMatch(
      /^Build the app/,
    ),
  );
  await expect.element(reopened.getByText("Review the build")).not.toBeInTheDocument();
});

it("fits History search and outcome on the tab line and lets Escape clear search before closing", async () => {
  const base = threadWithHistory("quick-agents-line", 1);
  const thread: FakeThread = {
    ...base,
    subagents: [
      agent(base.id, "build", "Build the app", "failed"),
      agent(base.id, "review", "Review the build", "completed"),
    ],
  };
  using _environment = installFakeEnvironment([thread]);
  await using _app = await mountApp(thread.id);

  await page.getByRole("button", { name: /^Agents:/ }).click();
  const quickLook = area("Agents in this thread");
  await quickLook.getByRole("tab", { name: /^History/ }).click();
  const history = quickLook.getByRole("list", { name: "Agent history" });
  const tabList = quickLook.getByRole("tablist", { name: "Agent sessions" }).element();
  const search = quickLook.getByRole("searchbox", { name: "Search agent history" });
  const outcome = quickLook.getByRole("button", { name: "Outcome: All" });
  await expect.element(search).toBeVisible();
  const line = tabList.getBoundingClientRect();
  for (const control of [search.element(), outcome.element()]) {
    const box = control.getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(line.top);
    expect(box.bottom).toBeLessThanOrEqual(line.bottom);
    expect(box.left).toBeGreaterThan(line.right);
  }
  const field = search.element().getBoundingClientRect();
  expect(field.width).toBeGreaterThanOrEqual(120);
  expect(field.width).toBeLessThanOrEqual(240);
  expect(history.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(line.bottom);

  await outcome.click();
  await page.getByRole("menuitemradio", { name: "Failed" }).click();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  await expect.element(quickLook.getByRole("button", { name: "Outcome: Failed" })).toBeVisible();
  await expect.element(history.getByText("Review the build")).not.toBeInTheDocument();
  await search.fill("nothing like this");
  await expect.element(quickLook.getByText("No agents match this filter.")).toBeVisible();
  // Escape clears the query first and leaves the quick look open; the next Escape closes it.
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(history.getByText("Build the app")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(quickLook).not.toBeInTheDocument();
});

it("names each related chat's relationship once and opens it in a tile", async () => {
  const parent: FakeThread = { ...threadWithHistory("quick-parent", 1), title: "Parent thread" };
  const side: FakeThread = {
    ...threadWithHistory("quick-side", 1),
    title: "Side question",
    sideChatOf: parent.id,
  };
  using _environment = installFakeEnvironment([parent, side]);
  await using _app = await mountApp(parent.id);

  await page.getByRole("button", { name: "Agents: related chats" }).click();
  const quickLook = area("Agents in this thread");
  const row = quickLook.getByRole("button", { name: /Side question/ });
  await vi.waitFor(() => expect(row.element().textContent).toMatch(/Side question\s*Side chat/));
  // The Related tab names the list, so no section heading repeats it.
  await expect
    .element(quickLook.getByRole("heading", { name: "Side chats" }))
    .not.toBeInTheDocument();
  await row.click();
  await expect.element(page.getByText(/^Answer 0 for quick-side/)).toBeVisible();
});

it("shows each automation's latest result and turns an eligible rule on for this thread only", async () => {
  const thread = threadWithHistory("quick-automations", 1);
  const event = { type: "event" as const, event: "thread_settled" as const };
  const summaries = [
    { id: "digest", title: "Daily digest", threadId: thread.id, enabled: true },
    {
      id: "watcher",
      title: "Land watcher",
      threadId: null,
      enabled: true,
      schedule: event,
      disabledThreadIds: [thread.id],
    },
    { id: "paused", title: "Paused check", threadId: null, enabled: false, schedule: event },
  ];
  const fullTask = (summary: (typeof summaries)[number], fields: Record<string, unknown>) => ({
    prompt: `What ${summary.title} does.`,
    projectId: "project-render",
    createdBy: "user",
    schedule: { type: "interval", everyMs: 3_600_000 },
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
    ...summary,
    ...fields,
  });
  using summaryStream = answerStream<{ tasks: ReadonlyArray<unknown> }>(
    WS_METHODS.scheduledTasksSubscribeSummaries,
  );
  using liveStream = answerStream<{ tasks: ReadonlyArray<unknown> }>(
    WS_METHODS.scheduledTasksSubscribe,
  );
  const threadToggles: unknown[] = [];
  using _toggle = answerRpc(WS_METHODS.scheduledTasksSetThreadEnabled, (input) => {
    threadToggles.push(input);
    return Effect.succeed({});
  });
  using _environment = installFakeEnvironment([thread]);
  appAtomRegistry.refresh(
    serverEnvironment.scheduledTaskSummariesLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  await using _app = await mountApp(thread.id);
  await act(() => summaryStream.emit({ tasks: summaries }));

  await page.getByRole("button", { name: /^Automations?:/ }).click();
  const quickLook = area("Automations on this thread");
  await act(() =>
    liveStream.emit({
      tasks: [
        fullTask(summaries[0]!, {
          lastRunAt: "2026-01-01T00:00:00.000Z",
          lastRunStatus: "failed",
        }),
      ],
    }),
  );
  const onThread = quickLook.getByRole("list", { name: "Automations on this thread" });
  await vi.waitFor(() =>
    expect(onThread.element().textContent).toMatch(/Daily digest\s*Sends here/),
  );
  await vi.waitFor(() => expect(onThread.element().textContent).toMatch(/Last: Failed \d+\w* ago/));
  // A rule switched off here is not on the thread, but Browse offers it.
  await expect.element(onThread.getByText("Land watcher")).not.toBeInTheDocument();

  await quickLook.getByRole("tab", { name: /^Browse/ }).click();
  const rules = quickLook.getByRole("list", { name: "Event rules for this thread" });
  await vi.waitFor(() => expect(rules.element().textContent).toMatch(/Land watcher.*Off here/));
  await expect
    .element(rules.getByRole("switch", { name: "Turn on Paused check for this thread" }))
    .toBeDisabled();
  await rules.getByRole("switch", { name: "Turn on Land watcher for this thread" }).click();
  await vi.waitFor(() =>
    expect(threadToggles).toEqual([
      { id: ScheduledTaskId.make("watcher"), threadId: ThreadId.make(thread.id), enabled: true },
    ]),
  );
});
