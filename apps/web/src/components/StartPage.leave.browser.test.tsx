import { createMemoryHistory } from "@tanstack/react-router";
import {
  type Profile,
  ProfileId,
  ProjectId,
  WEAVE_PROJECT_FILE_NAME,
  WS_METHODS,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import { isMacPlatform } from "@weave/shared/keybindings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import "~/index.css";
import { readWeaveProjectFile } from "~/lib/weaveProjectFileDefaults";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { openProfile } from "~/profiles/profiles";
import { getRouter } from "~/router";
import { installCommandPaletteCommands } from "~/shortcuts/commandPaletteCommands";
import { projectEnvironment } from "~/state/projects";
import {
  answerRpc,
  dispatchedCommands,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const SCRATCH_ID = ProjectId.make("scratch");
const threadPath = `/${ENVIRONMENT_ID}/picked`;

/** The app on a page, with a server that takes its time to give the default folder. */
async function openApp(path: string, profiles: ReadonlyArray<Profile> = []) {
  await using stack = new AsyncDisposableStack();
  const size = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(size.width, size.height));
  await page.viewport(1280, 800);
  const drafts = useComposerDraftStore.getState();
  stack.defer(() => {
    useComposerDraftStore.setState(drafts, true);
  });
  const further = profiles[1];
  const picked = {
    ...threadWithHistory("picked", 1),
    ...(further ? { shell: { homeProfileId: further.id } } : {}),
  };
  stack.use(
    installFakeEnvironment([picked, threadWithHistory("other", 1)], {
      profiles,
      scratchWorkspaceRoot: "/workspace/scratch",
      extraProjects: [{ id: SCRATCH_ID, title: "scratch" }],
    }),
  );
  if (profiles[0]) openProfile(profiles[0], null);
  let giveFolder: (folder: { readonly projectId: ProjectId }) => void = () => {};
  const folder = new Promise<{ readonly projectId: ProjectId }>((resolve) => {
    giveFolder = resolve;
  });
  const asked = vi.fn(() => Effect.promise(() => folder));
  stack.use(answerRpc(WS_METHODS.projectsEnsureScratch, asked));
  stack.use(
    answerRpc(WS_METHODS.projectsReadFile, () =>
      Effect.succeed({
        relativePath: WEAVE_PROJECT_FILE_NAME,
        contents: "",
        byteLength: 0,
        truncated: false,
        exists: false,
      }),
    ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));
  /** Resolves once the app has had both answers a draft needs. */
  const answerFolder = () =>
    act(async () => {
      giveFolder({ projectId: SCRATCH_ID });
      // This one queues behind the app's own request.
      await runAtomCommand(appAtomRegistry, projectEnvironment.openScratch, {
        environmentId: ENVIRONMENT_ID,
        input: {},
      });
      await readWeaveProjectFile(ENVIRONMENT_ID, "/workspace/scratch");
    });
  // Requests for the folder wait for each other, so one left open would hold up the next test's.
  stack.defer(answerFolder);
  const askedForFolder = () =>
    vi.waitFor(() => expect(asked).toHaveBeenCalled(), { timeout: 10_000 });
  if (path === "/") await askedForFolder();
  return { stack: stack.move(), router, screen, askedForFolder, giveFolder: answerFolder };
}

type App = Awaited<ReturnType<typeof openApp>>;

async function clickThread({ screen, router }: App, name: string) {
  const row = screen.getByRole("navigation", { name: "Threads" }).getByText(`Thread ${name}`);
  {
    // The shift guard ignores presses on rows that moved in the last 500ms, as these did on load.
    // The clock runs on, or a row that moves during the click would count as moved just now.
    let now = 1e12;
    using _clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 1_000));
    await userEvent.click(row.first());
  }
  await arriveAt(router, `/${ENVIRONMENT_ID}/${name}`);
}
const arriveAt = (router: App["router"], path: string) =>
  vi.waitFor(() => expect(router.state.location.pathname).toBe(path), { timeout: 10_000 });
const arriveAtDraft = (router: App["router"]) =>
  vi.waitFor(() => expect(router.state.location.pathname).toSatisfy(isDraft), { timeout: 10_000 });
const isDraft = (path: string) => path.startsWith("/draft/");

const mod = isMacPlatform(navigator.platform) ? "Meta" : "Control";

it.each<readonly [string, (app: App) => Promise<unknown>]>([
  ["a click in the sidebar", (app) => clickThread(app, "picked")],
  [
    "Ctrl+K",
    async ({ router }) => {
      const stop = installCommandPaletteCommands(router);
      await using _shortcuts = { [Symbol.asyncDispose]: async () => stop() };
      await userEvent.keyboard(`{${mod}>}k{/${mod}}`);
      await page.getByRole("combobox").fill("picked");
      await userEvent.click(page.getByRole("option", { name: /Thread picked/ }).first());
    },
  ],
  // The desktop app opens a weave:// link this way.
  ["a link", ({ router }) => act(() => router.navigate({ href: threadPath }))],
])("keeps the thread opened by %s while the draft was prepared", async (_way, openThread) => {
  const app = await openApp("/");
  await using _app = app.stack;
  await openThread(app);
  await arriveAt(app.router, threadPath);

  await app.giveFolder();

  await expect.element(app.screen.getByRole("tab", { name: "Main chat" })).toBeVisible();
  expect(app.router.state.location.pathname).toBe(threadPath);
  expect(useComposerDraftStore.getState().draftThreadsByThreadKey).toEqual({});
  // Reading the thread marks it visited; nothing else reaches the server.
  expect(dispatchedCommands().filter(({ type }) => type !== "thread.visit")).toEqual([]);
  expect(page.getByText("Couldn’t start a new thread").elements()).toEqual([]);
});

it("keeps a word whole that is being typed when the draft would have opened", async () => {
  const app = await openApp("/");
  await using _app = app.stack;
  await clickThread(app, "picked");
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("he");
  await app.giveFolder();
  await userEvent.keyboard("llo");
  await expect.element(editor).toHaveTextContent("hello");
  expect(app.router.state.location.pathname).toBe(threadPath);
});

it("opens a new thread for a user who waits where they asked for it", async () => {
  const app = await openApp(threadPath);
  await using _app = app.stack;
  await userEvent.click(app.screen.getByRole("button", { name: /^New thread/ }).first());
  await app.askedForFolder();
  await app.giveFolder();
  await arriveAtDraft(app.router);
});

it("opens no new thread over another that the user went to meanwhile", async () => {
  const app = await openApp(threadPath);
  await using _app = app.stack;
  await userEvent.click(app.screen.getByRole("button", { name: /^New thread/ }).first());
  await app.askedForFolder();
  await clickThread(app, "other");
  await app.giveFolder();
  await expect.element(app.screen.getByRole("tab", { name: "Main chat" })).toBeVisible();
  expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/other`);
  expect(useComposerDraftStore.getState().draftThreadsByThreadKey).toEqual({});
});

const PROFILES: ReadonlyArray<Profile> = [
  { id: ProfileId.make("work"), name: "Work", symbol: "briefcase", color: "indigo", first: true },
  {
    id: ProfileId.make("personal"),
    name: "Personal",
    symbol: "home",
    color: "emerald",
    first: false,
  },
];

it.each(["Switch to Personal", "Stay in Work"])(
  "opens no draft over the question about another profile's thread: %s",
  async (answer) => {
    const app = await openApp("/", PROFILES);
    await using _app = app.stack;
    void act(() => app.router.navigate({ href: threadPath }));
    const question = page.getByRole("alertdialog", { name: "This thread is in Personal" });
    await expect.element(question).toBeVisible();

    await app.giveFolder();
    await expect.element(question).toBeVisible();
    expect(useComposerDraftStore.getState().draftThreadsByThreadKey).toEqual({});

    await question.getByRole("button", { name: answer }).click();
    if (answer === "Stay in Work") await arriveAtDraft(app.router);
    else {
      await arriveAt(app.router, threadPath);
      await expect.element(app.screen.getByRole("tab", { name: "Main chat" })).toBeVisible();
      expect(app.router.state.location.pathname).toBe(threadPath);
      expect(useComposerDraftStore.getState().draftThreadsByThreadKey).toEqual({});
    }
    expect(page.getByText("Couldn’t start a new thread").elements()).toEqual([]);
  },
);

it("opens the draft for a user who waits on the start page", async () => {
  const app = await openApp("/");
  await using _app = app.stack;
  await app.giveFolder();
  await arriveAtDraft(app.router);
});

it("lists the draft it opened by itself only once something is typed, moving no row before", async () => {
  const app = await openApp("/");
  await using _app = app.stack;
  const list = app.screen.getByRole("navigation", { name: "Threads" });
  const draftRow = list.getByTestId("sidebar-draft-row");
  const thread = list.getByText("Thread picked").first();
  await expect.element(thread).toBeVisible();
  const topOf = () => thread.element().closest("li")!.offsetTop;
  const top = topOf();

  await app.giveFolder();
  await arriveAtDraft(app.router);
  const draftPath = app.router.state.location.pathname;
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(draftRow).not.toBeInTheDocument();
  expect(topOf()).toBe(top);

  await userEvent.click(editor);
  await userEvent.keyboard("h");
  await expect.element(draftRow).toBeVisible();
  // Deleting it all again hides no row while the draft is open.
  await userEvent.keyboard("{Backspace}");
  await expect.element(editor).toHaveTextContent("");
  await expect.element(draftRow).toBeVisible();

  // Left empty, it goes as any draft does; left with text, it stays and can be opened again.
  await clickThread(app, "picked");
  await expect.element(draftRow).not.toBeInTheDocument();
  await act(() => app.router.history.back());
  await arriveAt(app.router, draftPath);
  await expect.element(draftRow).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("hello");
  await clickThread(app, "picked");
  await expect.element(draftRow.getByText("hello")).toBeVisible();
  await userEvent.click(draftRow);
  await arriveAt(app.router, draftPath);
  await expect.element(draftRow).toBeVisible();
  await expect.element(editor).toHaveTextContent("hello");
});

it("lists the draft it opened by itself when the user asks for a new thread", async () => {
  const app = await openApp("/");
  await using _app = app.stack;
  const list = app.screen.getByRole("navigation", { name: "Threads" });
  await app.giveFolder();
  await arriveAtDraft(app.router);
  const draftPath = app.router.state.location.pathname;
  const draftRow = list.getByTestId("sidebar-draft-row");
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await expect.element(draftRow).not.toBeInTheDocument();
  await userEvent.click(app.screen.getByRole("button", { name: /^New thread/ }).first());
  await expect.element(draftRow).toBeVisible();
  expect(app.router.state.location.pathname).toBe(draftPath);
});
