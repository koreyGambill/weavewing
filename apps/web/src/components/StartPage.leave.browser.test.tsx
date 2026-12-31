import { createMemoryHistory } from "@tanstack/react-router";
import { ProjectId, WEAVE_PROJECT_FILE_NAME, WS_METHODS } from "@weave/contracts";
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
async function openApp(path: string) {
  await using stack = new AsyncDisposableStack();
  const size = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(size.width, size.height));
  await page.viewport(1280, 800);
  const drafts = useComposerDraftStore.getState();
  stack.defer(() => {
    useComposerDraftStore.setState(drafts, true);
  });
  stack.use(
    installFakeEnvironment([threadWithHistory("picked", 1), threadWithHistory("other", 1)], {
      scratchWorkspaceRoot: "/workspace/scratch",
      extraProjects: [{ id: SCRATCH_ID, title: "scratch" }],
    }),
  );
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
  return {
    stack: stack.move(),
    router,
    screen,
    askedForFolder: () =>
      vi.waitFor(() => expect(asked).toHaveBeenCalledOnce(), { timeout: 10_000 }),
    /** Resolves once the start page has had both answers a draft needs. */
    giveFolder: () =>
      act(async () => {
        giveFolder({ projectId: SCRATCH_ID });
        // This one queues behind the start page's own request.
        await runAtomCommand(appAtomRegistry, projectEnvironment.openScratch, {
          environmentId: ENVIRONMENT_ID,
          input: {},
        });
        await readWeaveProjectFile(ENVIRONMENT_ID, "/workspace/scratch");
      }),
  };
}

async function openStartPage() {
  const app = await openApp("/");
  await app.askedForFolder();
  return app;
}

type App = Awaited<ReturnType<typeof openApp>>;

const threadRow = ({ screen }: App, name: string) =>
  screen.getByRole("navigation", { name: "Threads" }).getByText(`Thread ${name}`).first();
const isDraft = (path: string) => path.startsWith("/draft/");

const mod = isMacPlatform(navigator.platform) ? "Meta" : "Control";

it.each<readonly [string, (app: App) => Promise<unknown>]>([
  ["a click in the sidebar", (app) => userEvent.click(threadRow(app, "picked"))],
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
  const app = await openStartPage();
  await using _app = app.stack;
  await openThread(app);
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe(threadPath));

  await app.giveFolder();

  await expect.element(app.screen.getByRole("tab", { name: "Main chat" })).toBeVisible();
  expect(app.router.state.location.pathname).toBe(threadPath);
  expect(useComposerDraftStore.getState().draftThreadsByThreadKey).toEqual({});
  // Reading the thread marks it visited; nothing else reaches the server.
  expect(dispatchedCommands().filter(({ type }) => type !== "thread.visit")).toEqual([]);
  expect(page.getByText("Couldn’t start a new thread").elements()).toEqual([]);
});

it("keeps a word whole that is being typed when the draft would have opened", async () => {
  const app = await openStartPage();
  await using _app = app.stack;
  await userEvent.click(threadRow(app, "picked"));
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
  await vi.waitFor(() => expect(app.router.state.location.pathname).toSatisfy(isDraft));
});

it("opens no new thread over another that the user went to meanwhile", async () => {
  const app = await openApp(threadPath);
  await using _app = app.stack;
  await userEvent.click(app.screen.getByRole("button", { name: /^New thread/ }).first());
  await app.askedForFolder();
  await userEvent.click(threadRow(app, "other"));
  const otherPath = `/${ENVIRONMENT_ID}/other`;
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe(otherPath));
  await app.giveFolder();
  await expect.element(app.screen.getByRole("tab", { name: "Main chat" })).toBeVisible();
  expect(app.router.state.location.pathname).toBe(otherPath);
  expect(useComposerDraftStore.getState().draftThreadsByThreadKey).toEqual({});
});

it("opens the draft for a user who waits on the start page", async () => {
  const app = await openStartPage();
  await using _app = app.stack;
  await app.giveFolder();
  await vi.waitFor(() => expect(app.router.state.location.pathname).toSatisfy(isDraft));
});
