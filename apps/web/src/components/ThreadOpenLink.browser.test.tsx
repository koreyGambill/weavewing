import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { ORCHESTRATION_V2_WS_METHODS, ThreadId } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { openRelatedThread } from "~/lib/openRelatedThread";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { useToolSidebarStore } from "~/toolSidebarStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const thread = (id: string, title: string, more: Partial<FakeThread> = {}): FakeThread => ({
  ...threadWithHistory(id, 1),
  title,
  ...more,
});
const home = ThreadId.make("home");
const other = ThreadId.make("other");
const linked = [
  thread("other", "Other work"),
  thread("helper", "Own helper", { subagentOf: home }),
  thread("aside", "Own side chat", { sideChatOf: home }),
  thread("far-helper", "Helper elsewhere", { subagentOf: other }),
];

/** The app on a thread whose first message links to every thread in `linked` and `more`. */
async function openHome(more: ReadonlyArray<FakeThread> = []) {
  const threads = [...linked, ...more];
  const base = thread("home", "Home");
  const links = threads.map(
    ({ id, title }) => `[${title}](weave-thread://v2/${ENVIRONMENT_ID}/${id})`,
  );
  const [message, ...rest] = base.items;
  const items = [{ ...message!, text: links.join("\n\n") } as typeof message & object, ...rest];
  const stack = new DisposableStack();
  stack.use(installFakeEnvironment([{ ...base, items }, ...threads]));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useToolSidebarStore.setState({ open: false, pinned: false, locked: null, maximized: false });
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  await page.viewport(1280, 800);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/home`] }));
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  const link = (title: string) => page.getByRole("link", { name: `Thread, ${title}` });
  await expect.element(link("Other work")).toBeVisible();
  return {
    router,
    link,
    tab: (title: string) => page.getByRole("tab", { name: title }),
    path: () => router.state.location.pathname,
    async [Symbol.asyncDispose]() {
      await app[Symbol.asyncDispose]();
      stack.dispose();
    },
  };
}

it("goes to another top-level thread, and Back returns to the draft that was left", async () => {
  await using app = await openHome();
  const draft = scopeThreadRef(ENVIRONMENT_ID, home);
  act(() => useComposerDraftStore.getState().setPrompt(draft, "Half-written"));
  await app.link("Other work").click();
  await expect.poll(app.path).toBe(`/${ENVIRONMENT_ID}/other`);
  await expect.element(page.getByText(/^Answer 0 for other/)).toBeVisible();
  app.router.history.back();
  await expect.poll(app.path).toBe(`/${ENVIRONMENT_ID}/home`);
  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("Half-written");
  expect(app.tab("Other work").query()).toBeNull();
});

it("goes to another thread's helper as a thread of its own", async () => {
  await using app = await openHome();
  await app.link("Helper elsewhere").click();
  await expect.poll(app.path).toBe(`/${ENVIRONMENT_ID}/far-helper`);
});

it.each(["Own helper", "Own side chat"])(
  "opens the chat's %s in a tile beside it",
  async (title) => {
    await using app = await openHome();
    await app.link(title).click();
    await expect.element(app.tab(title)).toBeVisible();
    expect(app.path()).toBe(`/${ENVIRONMENT_ID}/home`);
  },
);

it.each([
  ["Linux x86_64", "Alt"],
  ["MacIntel", "Option"],
])("names the key on %s in the link's tooltip", async (platform, key) => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  await using app = await openHome();
  await app.link("Other work").hover();
  await expect
    .element(page.getByText(`Open Other work. ${key}+click opens it next to this chat`))
    .toBeVisible();
});

it.each([
  ["Alt+click", (link: ReturnType<typeof page.getByRole>) => link.click({ modifiers: ["Alt"] })],
  [
    "its menu",
    async (link: ReturnType<typeof page.getByRole>) => {
      await link.click({ button: "right" });
      await page.getByText("Open next to this chat").click();
    },
  ],
] as const)("opens a top-level thread beside the chat with %s", async (_name, open) => {
  await using app = await openHome();
  await open(app.link("Other work"));
  await expect.element(app.tab("Other work")).toBeVisible();
  expect(app.path()).toBe(`/${ENVIRONMENT_ID}/home`);
  // Already in a tile, a plain click still goes there.
  await app.link("Other work").click();
  await expect.poll(app.path).toBe(`/${ENVIRONMENT_ID}/other`);
});

it("keeps the browser's menu on selected text and images, which copies them", async () => {
  await using app = await openHome();
  const link = app.link("Other work");
  const rightClick = (target: Element) =>
    target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  const image = link.element().appendChild(document.createElement("img"));
  expect(rightClick(image)).toBe(true);
  image.remove();
  window.getSelection()!.selectAllChildren(link.element());
  expect(rightClick(link.element())).toBe(true);
  window.getSelection()!.removeAllRanges();
  expect(rightClick(link.element())).toBe(false);
});

it("lets the later of two clicks win when both threads have to be looked up", async () => {
  await using _app = await openHome();
  const slow = ThreadId.make("slow");
  const answers = new Map<string, () => void>();
  using _titles = answerRpc(ORCHESTRATION_V2_WS_METHODS.getThreadTitles, (input) => {
    const [id] = (input as { readonly threadIds: ReadonlyArray<ThreadId> }).threadIds;
    return Effect.promise(
      () =>
        new Promise<Record<string, string>>((resolve) =>
          answers.set(id!, () => resolve({ [id!]: "Archived" })),
        ),
    );
  });
  const went: string[] = [];
  const open = (id: ThreadId) =>
    openRelatedThread(scopeThreadRef(ENVIRONMENT_ID, home), scopeThreadRef(ENVIRONMENT_ID, id), {
      delegator: { environmentId: ENVIRONMENT_ID, projection: null },
      go: ({ threadId }) => went.push(threadId),
    });
  const asked = (id: string) =>
    vi.waitFor(() => expect(answers.has(id)).toBe(true), { timeout: 5_000 });
  const first = open(slow);
  await asked("slow");
  const second = open(ThreadId.make("later"));
  answers.get("slow")!();
  await first;
  await asked("later");
  answers.get("later")!();
  await second;
  expect(went).toEqual(["later"]);
});

it("opens a finished helper of the chat's own helper beside it, and another thread's as its own", async () => {
  // Left out of the shell, so their links carry the names the server looks up.
  const finished = { idleHelper: true } as const;
  await using app = await openHome([
    thread("deep", "Helper of own helper", { subagentOf: ThreadId.make("helper"), ...finished }),
    thread("far-deep", "Helper of far helper", {
      subagentOf: ThreadId.make("far-helper"),
      ...finished,
    }),
  ]);
  await app.link("Thread deep").click();
  await expect.element(app.tab("Thread deep")).toBeVisible();
  expect(app.path()).toBe(`/${ENVIRONMENT_ID}/home`);
  await app.link("Thread far-deep").click();
  await expect.poll(app.path).toBe(`/${ENVIRONMENT_ID}/far-deep`);
});
