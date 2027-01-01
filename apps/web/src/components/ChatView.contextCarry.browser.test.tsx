import { createMemoryHistory } from "@tanstack/react-router";
import {
  ORCHESTRATION_V2_WS_METHODS,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  type OrchestrationV2ProviderThread,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { rememberTimelinePosition } from "~/components/chat/timelineScrollAnchoring";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useToolSidebarStore } from "~/toolSidebarStore";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  acknowledgePendingCommand,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  runningRun,
  setFakeProviders,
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

const CODEX = ProviderInstanceId.make("codex");
const CODEX_DRIVER = ProviderDriverKind.make("codex");

/** A finished Codex thread whose provider thread lets it switch providers through a handoff. */
function codexThread(name: string, turns = 1) {
  const thread = threadWithHistory(name, turns);
  const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  const providerThread: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make(`provider-${name}`),
    driver: CODEX_DRIVER,
    providerInstanceId: CODEX,
    providerSessionId: null,
    appThreadId: thread.id,
    ownerNodeId: null,
    nativeThreadRef: { driver: CODEX_DRIVER, nativeId: `native-${name}`, strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: turns,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: null,
    nativeMetadata: null,
    goal: null,
    createdAt: at,
    updatedAt: at,
  };
  return { ...thread, providerThreads: [providerThread] };
}

async function renderThread(
  threadId: string,
  container?: HTMLElement,
  settingsOverrides?: Partial<typeof DEFAULT_CLIENT_SETTINGS>,
) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    ...settingsOverrides,
  });
  // Browser test files share localStorage, so the side area can start as another file left it.
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
  );
  await router.load();
  const app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
    ...(container === undefined ? {} : { container }),
  });
  return { app, router };
}

async function pickClaude() {
  await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
  // The picker lists only the active provider's models until you search.
  await userEvent.type(page.getByPlaceholder("Search models..."), "Opus");
  await page.getByRole("option", { name: /Opus 4\.6/ }).click();
  // Picking a model leaves the composer's settings menu open.
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText("Context handoff pending")).toBeVisible();
}

async function send(text: string) {
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.type(editor, text);
  await userEvent.keyboard("{Enter}");
}

const sentCarries = () =>
  dispatchedCommands().flatMap((command) =>
    command.type === "message.dispatch"
      ? [{ text: command.text, contextCarry: command.contextCarry }]
      : [],
  );

const carryControl = (label: string) =>
  page.getByRole("button", { name: `Context to hand off: ${label}`, exact: true });

it("shows progress and blocks repeat sends until the handoff preview settles", async () => {
  const thread = { ...codexThread("thread-preparing"), interactionMode: "plan" as const };
  const other = codexThread("thread-other");
  using _environment = installFakeEnvironment([thread, other], {
    acceptCommands: true,
    contextCarry: true,
    providerSwitchConsent: true,
    holdCommand: (command) => command.type === "thread.interaction-mode.set",
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
  });
  const preview = Deferred.makeUnsafe<{ type: "not_saved" }>();
  const request = vi.fn(() => Deferred.await(preview));
  using _preview = answerRpc(ORCHESTRATION_V2_WS_METHODS.previewProviderSwitch, request);
  const { app, router } = await renderThread(thread.id);
  await using _app = app;
  await expect.element(page.getByText("Answer 0 for thread-preparing.")).toBeVisible();
  await pickClaude();
  await send("Continue with the new model");
  const status = page.getByText("Preparing handoff…", { exact: true });
  await expect.element(status).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Preparing handoff…" })).toBeDisabled();
  await vi.waitFor(() =>
    expect(
      dispatchedCommands().some((command) => command.type === "thread.interaction-mode.set"),
    ).toBe(true),
  );
  expect(request).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  await acknowledgePendingCommand();
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  await expect.element(status).toBeVisible();
  await router.navigate({ href: `/${ENVIRONMENT_ID}/${other.id}` });
  await expect.element(page.getByText("Answer 0 for thread-other.")).toBeVisible();
  await expect.element(status).not.toBeInTheDocument();
  await router.navigate({ href: `/${ENVIRONMENT_ID}/${thread.id}` });
  await expect.element(status).toBeVisible();
  Deferred.doneUnsafe(preview, Effect.succeed({ type: "not_saved" as const }));
  await expect.element(status).not.toBeInTheDocument();
  expect(request).toHaveBeenCalledTimes(1);
  await expect
    .element(page.getByTestId("composer-editor"))
    .toHaveTextContent("Continue with the new model");
});

it("offers the carry on a switching pick, sends the chosen one, and sends whole explicitly by default", async () => {
  const plain = codexThread("thread-carry-default");
  const chosen = codexThread("thread-carry-chosen");
  using _environment = installFakeEnvironment([plain, chosen], {
    acceptCommands: true,
    contextCarry: true,
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
  });
  const { app, router } = await renderThread(plain.id);
  await using _app = app;
  await expect.element(page.getByText("Answer 0 for thread-carry-default.")).toBeVisible();
  await expect.element(carryControl("Whole conversation")).not.toBeInTheDocument();

  await pickClaude();
  await expect.element(carryControl("Whole conversation")).toBeVisible();
  await send("whole by default");
  await vi.waitFor(() =>
    expect(sentCarries()).toContainEqual({
      text: "whole by default",
      contextCarry: { mode: "whole" },
    }),
  );

  await router.navigate({ href: `/${ENVIRONMENT_ID}/${chosen.id}` });
  await expect.element(page.getByText("Answer 0 for thread-carry-chosen.")).toBeVisible();
  await pickClaude();
  const control = carryControl("Whole conversation");
  await control.click();
  await expect.element(page.getByRole("menuitemradio", { name: /^Messages first/ })).toBeVisible();
  // Summary waits for the server to say it can write one.
  await expect
    .element(page.getByRole("menuitemradio", { name: /^Summary/ }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect
    .element(page.getByRole("menuitemradio", { name: /^Messages first/ }))
    .not.toBeInTheDocument();
  await expect.element(control).toHaveFocus();

  await userEvent.keyboard("{Enter}");
  await page.getByRole("menuitem", { name: /^Recent/ }).click();
  await page.getByRole("menuitemradio", { name: "Last 64k tokens" }).click();
  await expect.element(carryControl("Last 64k tokens")).toBeVisible();
  await send("only the recent part");
  await vi.waitFor(() =>
    expect(sentCarries()).toContainEqual({
      text: "only the recent part",
      contextCarry: { mode: "recent", tokens: 64_000 },
    }),
  );
  // A sent choice is spent; the next switch starts from the whole conversation again.
  await expect.element(carryControl("Whole conversation")).toBeVisible();
});

it("says a send for another provider queues until the running turn ends", async () => {
  const idle = codexThread("thread-carry-running");
  // Picking a model saves it on the thread, so a Claude pick with a Codex run still active.
  const thread = {
    ...idle,
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-4-6",
    },
    runs: [...idle.runs, runningRun(idle.id, "thread-carry-running-active", 2, "active-user")],
  };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    contextCarry: true,
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
  });
  const { app } = await renderThread(thread.id, undefined, { followUpBehavior: "steer" });
  await using _app = app;
  await expect.element(page.getByText("Message for Claude, sent when this run ends")).toBeVisible();
  await userEvent.type(page.getByTestId("composer-editor"), "After this run");
  await expect.element(page.getByRole("button", { name: "Queue message" })).toBeVisible();
});

it("leaves the carry choice out when the server cannot honor it", async () => {
  const thread = codexThread("thread-carry-unsupported");
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
  });
  const { app } = await renderThread(thread.id);
  await using _app = app;
  await expect.element(page.getByText("Answer 0 for thread-carry-unsupported.")).toBeVisible();
  await pickClaude();
  await expect.element(carryControl("Whole conversation")).not.toBeInTheDocument();
});

it("brings the pending handoff row into view on a scrolled thread without yanking again", async () => {
  await import("~/index.css");
  await using viewport = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(1100, 720);

  const thread = codexThread("thread-carry-scroll", 20);
  const claudeTwoModels = {
    ...CLAUDE_PROVIDER,
    models: [
      ...CLAUDE_PROVIDER.models,
      {
        ...CLAUDE_PROVIDER.models[0]!,
        slug: "claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
      },
    ],
  };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    contextCarry: true,
    providers: [CODEX_PROVIDER, claudeTwoModels],
  });
  const container = document.createElement("div");
  container.style.cssText = "height: 720px; width: 1100px;";
  const { app } = await renderThread(thread.id, container);
  await using _app = app;
  await expect.element(page.getByText("Answer 19 for thread-carry-scroll.")).toBeVisible();

  const scroller = () => {
    const node = document.querySelector(".messages-timeline-scroll");
    if (!(node instanceof HTMLElement)) throw new Error("Timeline scroll container missing");
    return node;
  };
  const scrollUpAwayFromEnd = async () => {
    const node = scroller();
    expect(node.scrollHeight).toBeGreaterThan(node.clientHeight + 200);
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true, cancelable: true }));
    node.scrollTop = 0;
    node.dispatchEvent(new Event("scroll", { bubbles: false }));
    await expect.element(page.getByRole("button", { name: /Scroll to end/ })).toBeVisible();
  };
  const carryButtonInViewport = () => {
    const node = scroller();
    const button = document.querySelector(
      'button[aria-label="Context to hand off: Whole conversation"]',
    );
    if (!(button instanceof HTMLElement)) return false;
    const viewport = node.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    return rect.height > 0 && rect.top >= viewport.top && rect.bottom <= viewport.bottom;
  };

  await scrollUpAwayFromEnd();
  await pickClaude();
  await vi.waitFor(() => {
    expect(scroller().scrollTop).toBeGreaterThan(0);
    expect(carryButtonInViewport()).toBe(true);
  });

  // Scrolling back up while the switch remains pending must not yank the user back down.
  await scrollUpAwayFromEnd();
  await page.getByRole("button", { name: /Claude Opus 4\.6/ }).click();
  await userEvent.type(page.getByPlaceholder("Search models..."), "Sonnet");
  await page.getByRole("option", { name: /Sonnet 4\.6/ }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("button", { name: /Claude Sonnet 4\.6/ })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /Scroll to end.*Context handoff pending/ }))
    .toBeVisible();
  expect(scroller().scrollTop).toBe(0);
  expect(carryButtonInViewport()).toBe(false);
});

it("leaves the reader where they are when the providers arrive after a thread that switched", async () => {
  await import("~/index.css");
  await using viewport = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(1100, 720);
  const thread = {
    ...codexThread("thread-late-providers", 20),
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-4-6",
    },
  };
  using _environment = installFakeEnvironment([thread], {
    contextCarry: true,
    providers: [],
  });
  const row = `${thread.id}-user-3`;
  rememberTimelinePosition(
    `${ENVIRONMENT_ID}:${thread.id}`,
    { rowId: row, offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
    false,
  );
  const container = document.createElement("div");
  container.style.cssText = "height: 720px; width: 1100px;";
  const { app } = await renderThread(thread.id, container);
  await using _app = app;
  await expect.element(page.getByText("question 3", { exact: false })).toBeVisible();
  const fromTop = () =>
    (document.querySelector(`[data-timeline-row-id="${row}"]`)?.getBoundingClientRect().top ??
      Infinity) - document.querySelector(".messages-timeline-scroll")!.getBoundingClientRect().top;
  await vi.waitFor(() => expect(fromTop()).toBeCloseTo(0, -0.5), 10_000);

  await act(() => setFakeProviders([CODEX_PROVIDER, CLAUDE_PROVIDER]));

  await expect.element(carryControl("Whole conversation")).toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: /Scroll to end/ })).toBeVisible();
  expect(fromTop()).toBeCloseTo(0, -0.5);
});
