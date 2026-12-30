import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  RuntimeRequestId,
  type ThreadId,
  type ThreadWorkspace,
  WS_METHODS,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import * as DateTime from "effect/DateTime";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { useToolSidebarStore } from "~/toolSidebarStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  emitThreadShell,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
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

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@weave/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+shift+]", command: "thread.next", when: "!previewFocus && !previewOpen" },
    { key: "mod+1", command: "thread.jump.1", when: "!previewFocus" },
    { key: "f8", command: "waiting.next", when: "!terminalFocus" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});

it("steps through the threads that need the user in list order, and says when none does", async () => {
  const asking = (name: string, kind: "command" | "user_input", action: string): FakeThread => ({
    ...threadWithHistory(name, 1),
    shell: {
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make(`${name}-request`),
        kind,
        createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
        action,
      },
    },
  });
  const threads = [
    threadWithHistory("quiet", 1),
    asking("approves", "command", "Check the links"),
    threadWithHistory("calm", 1),
    asking("asks", "user_input", "Which color fits?"),
  ];
  using _environment = installFakeEnvironment(threads);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/quiet`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect
    .element(page.getByRole("img", { name: "Needs you: Waits for your approval" }))
    .toBeVisible();
  await expect
    .element(page.getByRole("img", { name: "Needs you: 1 question for you" }))
    .toBeVisible();

  const listed = [...document.querySelectorAll<HTMLElement>("[data-thread-item]")].map((row) =>
    row.dataset.threadItem!.split(":").at(-1)!,
  );
  const start = listed.indexOf("quiet");
  const expected = [...listed.slice(start), ...listed.slice(0, start)].filter(
    (id) => id === "approves" || id === "asks",
  );
  expect(expected).toHaveLength(2);
  for (const id of [...expected, expected[0]!]) {
    await userEvent.keyboard("{F8}");
    await vi.waitFor(() =>
      expect(router.history.location.pathname).toBe(`/${ENVIRONMENT_ID}/${id}`),
    );
  }
});

it("lands on the next thread's first question, and leaves the message box to a user who types", async () => {
  const asking = (name: string): FakeThread => ({
    ...threadWithHistory(name, 1),
    shell: {
      waitingCounts: { question: 1, task: 0 },
      waiting: [{ kind: "question", ref: "Q1", key: "Q1", title: `Ship ${name}?`, state: "open" }],
    },
  });
  const threads = [threadWithHistory("quiet", 1), asking("alpha"), asking("beta")];
  using _environment = installFakeEnvironment(threads);
  using _workspace = answerRpc(WS_METHODS.threadWorkspaceGet, (input: { threadId: ThreadId }) =>
    Effect.succeed({
      threadId: input.threadId,
      revision: 1,
      items: [],
      artifacts: [],
      summaryNotes: "",
      childPreamble: "",
      updatedAt: null,
      questions: [
        {
          id: "Q1",
          prompt: `Ship ${input.threadId}?`,
          options: [
            { id: "yes", label: "Yes", description: "" },
            { id: "no", label: "No", description: "" },
          ],
          recommendedOptionIds: [],
          multiSelect: false,
          state: "open",
          createdAt: "2026-01-01T00:00:00.000Z",
          closedAt: null,
          answer: null,
          answeredBy: null,
          replacedBy: null,
        },
      ],
    } satisfies ThreadWorkspace),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  // F8 opens the side panel, which would cover the next test's page.
  using _panel = {
    [Symbol.dispose]: () => useToolSidebarStore.setState(useToolSidebarStore.getInitialState()),
  };
  await page.viewport(1600, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/quiet`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const panel = page.getByRole("complementary", { name: "Side panel" });
  const thread = () => router.history.location.pathname.split("/").at(-1);
  const box = page.getByTestId("composer-editor");
  await expect.element(box).toBeVisible();
  await expect.element(page.getByText("Thread alpha").first()).toBeVisible();

  // Once with the panel closed, once with it open on the other thread.
  for (const _step of [1, 2]) {
    const before = thread();
    await userEvent.keyboard("{F8}");
    await vi.waitFor(() => expect(thread()).not.toBe(before));
    await expect.element(panel.getByText(`Ship ${thread()}?`).first()).toBeVisible();
    await expect.element(panel.getByRole("radio", { name: /^Yes/ })).toHaveFocus();
    // Held, the key goes no further.
    const reached = thread();
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F8", code: "F8", repeat: true, bubbles: true }),
    );
    expect(thread()).toBe(reached);
  }

  await userEvent.click(box);
  await userEvent.keyboard("Half a thought");
  const before = thread();
  await userEvent.keyboard("{F8}");
  await vi.waitFor(() => expect(thread()).not.toBe(before));
  await expect.element(panel.getByText(`Ship ${thread()}?`).first()).toBeVisible();
  await expect.element(panel.getByRole("radio", { name: /^Yes/ })).toBeVisible();
  await expect.element(box).toHaveFocus();

  // With the other thread answered there is nowhere to step, and this one's question takes over.
  await userEvent.click(panel.getByRole("button", { name: /^Q1 Ship/ }));
  await expect.element(panel.getByRole("radio", { name: /^Yes/ })).not.toBeInTheDocument();
  await emitThreadShell({ ...threads.find(({ id }) => id === before)!, shell: {} });
  await userEvent.keyboard("{F8}");
  await expect.element(page.getByText("Only this thread needs you")).toBeVisible();
  await expect.element(panel.getByRole("radio", { name: /^Yes/ })).toHaveFocus();
});

it("stays put and says so when no thread needs the user", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("quiet", 1)]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/quiet`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText("Thread quiet").first()).toBeVisible();
  await userEvent.keyboard("{F8}");
  await expect.element(page.getByText("Nothing needs you right now")).toBeVisible();
  expect(router.history.location.pathname).toBe(`/${ENVIRONMENT_ID}/quiet`);
});

it("leaves thread shortcuts and their hints to the preview when their rules exclude it", async () => {
  const [first, second] = [threadWithHistory("thread-a", 1), threadWithHistory("thread-b", 1)];
  using _environment = installFakeEnvironment([first, second]);
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Thread ${second.id}`).first()).toBeVisible();

  const previewChrome = document.createElement("div");
  previewChrome.dataset.previewPanelMode = "browser";
  // Above the app, whose sidebar would otherwise cover it.
  previewChrome.style.cssText = "position: fixed; top: 0; left: 50%; z-index: 1000";
  previewChrome.innerHTML = '<button type="button">Reload</button>';
  document.body.append(previewChrome);
  using _chrome = { [Symbol.dispose]: () => previewChrome.remove() };

  const press = () => userEvent.keyboard("{Control>}{Shift>}]{/Shift}{/Control}");
  const jumpHint = () => document.querySelector("[data-jump-hint]");
  const whileHoldingControl = async (assertJumpHints: () => void) => {
    // Every deadline reads as due on subscribe, so hints skip the hold delay.
    let now = Date.parse("2026-01-01T00:00:00.000Z");
    using _clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));
    await userEvent.keyboard("{Control>}");
    await act(() => {});
    await vi.waitFor(assertJumpHints);
    await userEvent.keyboard("{/Control}");
  };
  const firstPath = `/${ENVIRONMENT_ID}/${first.id}`;

  await userEvent.click(page.getByRole("button", { name: "Reload" }));
  await press();
  expect(router.history.location.pathname).toBe(firstPath);
  await whileHoldingControl(() => expect(jumpHint()).toBeNull());

  const firstRef = scopeThreadRef(ENVIRONMENT_ID, first.id);
  await act(() => useRightPanelStore.getState().openBrowser(firstRef, null));
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  await press();
  expect(router.history.location.pathname).toBe(firstPath);

  await act(() => useRightPanelStore.getState().close(firstRef));
  await press();
  await vi.waitFor(() =>
    expect(router.history.location.pathname).toBe(`/${ENVIRONMENT_ID}/${second.id}`),
  );
  await whileHoldingControl(() => expect(jumpHint()).not.toBeNull());
});
