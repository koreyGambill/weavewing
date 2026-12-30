import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { threadQuestionAnswerRecord } from "@weave/client-runtime/state/thread-questions";
import { type ThreadQuestion, type ThreadWorkspace, WS_METHODS } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
// What the docked panel covers comes from measured layout, which needs the app's styles.
import "~/index.css";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useRightPanelStore } from "../rightPanelStore";
import { useToolSidebarStore } from "../toolSidebarStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  setFakeServerSettings,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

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

it("keeps the question card and composer clear of a docked side panel but leaves message text in place", async () => {
  // A thread waiting on Q1, whose answer is already in the composer, so the card shows Remove from message.
  const thread = {
    ...threadWithHistory("docked-panel", 1),
    shell: {
      waitingCounts: { question: 1, task: 0 },
      waiting: [
        {
          kind: "question" as const,
          ref: "Q1",
          key: "Q1",
          title: "Checks",
          state: "open" as const,
        },
      ],
    },
  };
  const question: ThreadQuestion = {
    id: "Q1",
    prompt: "Which checks should run before a landing?",
    options: ["Format and lint", "Typecheck", "Focused tests", "Full suite"].map(
      (label, index) => ({ id: `check-${index + 1}`, label, description: "" }),
    ),
    recommendedOptionIds: [],
    multiSelect: true,
    state: "open",
    createdAt: "2026-03-17T19:12:28.000Z",
    closedAt: null,
    answer: { chosenOptionIds: ["check-2"], notes: "", submittedAt: null, draftRevision: 1 },
    answeredBy: null,
    replacedBy: null,
  };
  const workspace = {
    threadId: thread.id,
    revision: 1,
    items: [],
    artifacts: [],
    questions: [question],
    summaryNotes: "",
    childPreamble: "",
    updatedAt: null,
  } as ThreadWorkspace;
  using _environment = installFakeEnvironment([thread]);
  using _workspace = answerRpc(WS_METHODS.threadWorkspaceGet, () => Effect.succeed(workspace));
  setFakeServerSettings({ waitingCardsEnabled: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(threadRef, "Here is my answer ");
  drafts.setArtifactAnswers(threadRef, [threadQuestionAnswerRecord(thread.id, question)!]);
  useToolSidebarStore.setState({ open: false, pinned: false, locked: null, maximized: false });
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  const cancel = page
    .getByRole("region", { name: /^Q1: Which checks/ })
    .getByRole("button", { name: "Remove from message", exact: true });
  const submit = page.getByRole("button", { name: "Submit message", exact: true });
  const messageText = page.getByText(`Answer 0 for ${thread.id}.`);
  await expect.element(cancel).toBeVisible();
  await expect.element(submit).toBeVisible();
  await expect.element(messageText).toBeVisible();
  const message = messageText.element();
  const messageWidth = message.getBoundingClientRect().width;

  await act(() => {
    const { dispatch } = useToolSidebarStore.getState();
    dispatch({ type: "show", view: "calendar" });
    dispatch({ type: "pin" });
  });
  await using _panel = {
    [Symbol.asyncDispose]: () =>
      act(() => useToolSidebarStore.getState().dispatch({ type: "close" })),
  };
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toBeVisible();
  await vi.waitFor(() => {
    const edge = panel.element().getBoundingClientRect().left;
    // The panel does cover the chat column here.
    expect(edge).toBeLessThan(message.getBoundingClientRect().right);
    expect(cancel.element().getBoundingClientRect().right).toBeLessThanOrEqual(edge);
    expect(submit.element().getBoundingClientRect().right).toBeLessThanOrEqual(edge);
  });
  expect(message.getBoundingClientRect().width).toBe(messageWidth);
});

it("narrows the chat beside a side panel that takes real room, without doubling the clearance", async () => {
  const thread = threadWithHistory("docked-panel-room", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useToolSidebarStore.setState({
    open: false,
    pinned: false,
    locked: null,
    maximized: false,
    takesRoom: false,
  });
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const messageText = page.getByText(`Answer 0 for ${thread.id}.`);
  await expect.element(messageText).toBeVisible();
  const submit = page.getByRole("button", { name: "Submit message", exact: true });

  await act(() => {
    const { dispatch } = useToolSidebarStore.getState();
    dispatch({ type: "show", view: "calendar" });
    dispatch({ type: "pin" });
  });
  await using _panel = {
    [Symbol.asyncDispose]: () =>
      act(() => {
        useToolSidebarStore.setState({ takesRoom: false });
        useToolSidebarStore.getState().dispatch({ type: "close" });
      }),
  };
  const panel = page.getByRole("complementary", { name: "Side panel" });
  const dock = panel.getByRole("button", { name: "Dock panel" });
  await vi.waitFor(() =>
    expect(panel.element().getBoundingClientRect().left).toBeLessThan(
      messageText.element().getBoundingClientRect().right,
    ),
  );

  await dock.click();
  const overlay = panel.getByRole("button", { name: "Overlay panel" });
  await expect.element(overlay).toBeVisible();
  await expect.element(dock).not.toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem("weavewing_tool_sidebar")!).state.takesRoom).toBe(true);
  const composer = document.querySelector<HTMLElement>('[data-workspace-area="composer"]')!;
  await vi.waitFor(() => {
    const edge = panel.element().getBoundingClientRect().left;
    expect(messageText.element().getBoundingClientRect().right).toBeLessThanOrEqual(edge);
    expect(submit.element().getBoundingClientRect().right).toBeLessThanOrEqual(edge);
    // The chat already ends at the panel, so the composer pads no further.
    expect(composer.style.getPropertyValue("--docked-tool-clearance")).toMatch(/^(0px)?$/);
  });

  await overlay.click();
  await vi.waitFor(() =>
    expect(panel.element().getBoundingClientRect().left).toBeLessThan(
      messageText.element().getBoundingClientRect().right,
    ),
  );
});

it("leaves the message box its width under a side panel that covers nearly all of a second chat", async () => {
  const thread = threadWithHistory("covered-composer", 1);
  const second = threadWithHistory("covered-second", 1);
  using _environment = installFakeEnvironment([thread, second]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useToolSidebarStore.setState({
    open: false,
    pinned: false,
    locked: null,
    maximized: false,
    takesRoom: false,
    width: 420,
  });
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await act(() =>
    useRightPanelStore
      .getState()
      .openRelatedThread(
        scopeThreadRef(ENVIRONMENT_ID, thread.id),
        scopeThreadRef(ENVIRONMENT_ID, second.id),
        "thread",
        second.title,
        "tile-2",
      ),
  );
  await expect.element(page.getByText(`Answer 0 for ${second.id}.`)).toBeVisible();
  const chat = document
    .querySelector("[data-related-thread-pane]")!
    .querySelector("[data-chat-composer-overlay]")!;
  const stack = chat.querySelector("[data-chat-composer-stack]")!;

  await act(() => {
    const { dispatch } = useToolSidebarStore.getState();
    dispatch({ type: "show", view: "calendar" });
    dispatch({ type: "pin" });
  });
  await using _panel = {
    [Symbol.asyncDispose]: () =>
      act(() => useToolSidebarStore.getState().dispatch({ type: "close" })),
  };
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await vi.waitFor(() => {
    const { left, width } = chat.getBoundingClientRect();
    const uncovered = panel.element().getBoundingClientRect().left - left;
    // Too little is left for a line of text.
    expect(uncovered).toBeGreaterThan(0);
    expect(uncovered).toBeLessThan(240);
    expect(stack.getBoundingClientRect().width).toBeGreaterThan(width - 60);
  });
});

it("moves the composer only as far as an overlaying side panel actually covers it", async () => {
  const thread = threadWithHistory("overlay-composer", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useToolSidebarStore.setState({
    open: false,
    pinned: false,
    locked: null,
    maximized: false,
    takesRoom: false,
    width: 320,
  });
  await page.viewport(1813, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const messageText = page.getByText(`Answer 0 for ${thread.id}.`);
  await expect.element(messageText).toBeVisible();
  const stack = document.querySelector<HTMLElement>("[data-chat-composer-stack]")!;
  const overlayArea = document.querySelector<HTMLElement>("[data-chat-composer-overlay]")!;
  const bounds = () => stack.getBoundingClientRect();
  const before = bounds();
  // Opening the panel also shows its strip, which narrows the whole chat, so "in place" means
  // centered in the chat as before rather than at the same pixel.
  const expectCentered = () => {
    const area = overlayArea.getBoundingClientRect();
    expect(bounds().left + bounds().width / 2).toBeCloseTo(area.left + area.width / 2, 0);
    expect(bounds().width).toBeCloseTo(before.width, 0);
  };
  expectCentered();

  await act(() => {
    const { dispatch } = useToolSidebarStore.getState();
    dispatch({ type: "show", view: "calendar" });
    dispatch({ type: "pin" });
  });
  await using _panel = {
    [Symbol.asyncDispose]: () =>
      act(() => {
        useToolSidebarStore.setState({ takesRoom: false });
        useToolSidebarStore.getState().dispatch({ type: "close" });
      }),
  };
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toBeVisible();
  const edge = () => panel.element().getBoundingClientRect().left;
  // Measure where the panel settles, not where its slide-in passes.
  await Promise.all(
    panel
      .element()
      .getAnimations({ subtree: true })
      .map((run) => run.finished),
  );
  // The overlay starts past the composer, so it has no reason to move.
  await vi.waitFor(() => {
    const area = overlayArea.getBoundingClientRect();
    expect(edge()).toBeGreaterThan(area.left + (area.width + before.width) / 2);
  });
  await vi.waitFor(expectCentered);

  // A narrower window puts the panel over the composer's natural place; it shifts by the overlap alone.
  await page.viewport(1550, 900);
  await vi.waitFor(() => {
    const now = bounds();
    expect(now.right).toBeLessThanOrEqual(edge());
    expect(edge() - now.right).toBeLessThan(16);
    expect(now.width).toBeCloseTo(before.width, 0);
  });

  // Too narrow to fit beside the panel at full width, it narrows but stays clear and usable.
  await page.viewport(1000, 900);
  await vi.waitFor(() => {
    const now = bounds();
    expect(now.right).toBeLessThanOrEqual(edge());
    expect(now.width).toBeLessThan(before.width);
    expect(now.width).toBeGreaterThan(200);
  });

  // Docked, the chat itself narrows, and closing restores the original place.
  await page.viewport(1813, 900);
  await act(() => useToolSidebarStore.getState().dispatch({ type: "takeRoom" }));
  await vi.waitFor(() => expect(bounds().right).toBeLessThanOrEqual(edge()));
  await act(() => useToolSidebarStore.getState().dispatch({ type: "takeRoom" }));
  await act(() => useToolSidebarStore.getState().dispatch({ type: "close" }));
  await vi.waitFor(() => expect(bounds().left).toBeCloseTo(before.left, 0));
  expectCentered();
});
