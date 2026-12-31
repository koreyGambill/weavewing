import { createMemoryHistory } from "@tanstack/react-router";
import {
  DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
  type DesktopAppActivationRequest,
  type PreviewSessionSnapshot,
  ProjectId,
  ThreadId,
  WEAVE_PROJECT_FILE_NAME,
  WS_METHODS,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { useClosedViewStore } from "~/closedViewStore";
import { openCommandPalette } from "~/commandPaletteBus";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import "~/index.css";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import {
  acknowledgePendingCommand,
  answerRpc,
  emitProject,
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

const NEW_ID = ProjectId.make("made");
const FIRST = ThreadId.make("first");
const pathOf = (thread: string) => `/${ENVIRONMENT_ID}/${thread}`;
const quiet = Promise.resolve(null);

/** The desktop app, as far as these actions need it; everything else in it answers nothing. */
const desktopBridge = (parts: Record<string, unknown>) =>
  new Proxy(parts, {
    get: (known, name) => {
      if (Reflect.has(known, name)) return Reflect.get(known, name);
      if (/^on[A-Z]/.test(String(name))) return () => () => undefined;
      if (/^(get|set|is|list)[A-Z]/.test(String(name))) return () => quiet;
      return undefined;
    },
  });

/** The app on the first of two threads, with a server that answers slow requests only on `answer`. */
async function openApp(bridge?: Record<string, unknown>) {
  await using stack = new AsyncDisposableStack();
  const size = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(size.width, size.height));
  await page.viewport(1280, 800);
  if (bridge) {
    Reflect.set(
      window,
      "desktopBridge",
      desktopBridge({ getLocalEnvironmentBootstraps: () => [], ...bridge }),
    );
    stack.defer(() => {
      Reflect.deleteProperty(window, "desktopBridge");
    });
  }
  const drafts = useComposerDraftStore.getState();
  stack.defer(() => {
    useComposerDraftStore.setState(drafts, true);
  });
  useRightPanelStore.setState({ byThreadKey: {} });
  let isWaiting = false;
  let release = () => {};
  let createdId: ProjectId | undefined;
  const answered = new Promise<void>((resolve) => {
    release = resolve;
  });
  const slowly = (method: string, value: unknown) =>
    stack.use(
      answerRpc(method, (input: { readonly projectId?: ProjectId }) => {
        isWaiting = true;
        createdId = input.projectId;
        return Effect.promise(() => answered).pipe(Effect.as(value));
      }),
    );
  let isUnarchiving = false;
  stack.use(
    installFakeEnvironment([threadWithHistory("first", 1), threadWithHistory("other", 1)], {
      scratchWorkspaceRoot: "/workspace/made",
      newProjectsRoot: "/workspace",
      extraProjects: [{ id: NEW_ID, title: "made" }],
      acceptCommands: true,
      holdCommand: ({ type }) => {
        if (type !== "thread.unarchive") return false;
        isWaiting = true;
        isUnarchiving = true;
        return true;
      },
    }),
  );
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
  slowly(WS_METHODS.projectsEnsureScratch, { projectId: NEW_ID });
  slowly(WS_METHODS.projectsCreateNew, { projectId: NEW_ID, workspaceRoot: "/workspace/made" });
  slowly(WS_METHODS.projectsMutate, { sequence: 1 });
  slowly(WS_METHODS.previewOpen, closedBrowser);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [pathOf(FIRST)] }));
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  const threads = page.getByRole("navigation", { name: "Threads" });
  return {
    stack: stack.move(),
    router,
    threads,
    path: () => router.state.location.pathname,
    isWaiting: () => isWaiting,
    answer: () =>
      act(async () => {
        release();
        await answered;
        if (isUnarchiving) await acknowledgePendingCommand();
        if (createdId) await emitProject({ id: createdId, workspaceRoot: "/workspace/folder" });
      }),
  };
}
type App = Awaited<ReturnType<typeof openApp>>;

const closedBrowser: PreviewSessionSnapshot = {
  threadId: FIRST,
  tabId: "tab_1",
  navStatus: { _tag: "Idle" },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-01-01T00:00:01.000Z",
} as PreviewSessionSnapshot;

const createProject = async () => {
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("New project", { exact: true }).click();
  await page.getByRole("combobox").fill("made");
  await userEvent.keyboard("{Enter}");
};
const closePalette = async () => {
  await userEvent.keyboard("{Escape}{Escape}{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
};
const reopenBrowser = async () => {
  useClosedViewStore.setState({ entries: [] });
  useClosedViewStore.getState().remember({
    kind: "browser",
    threadRef: { environmentId: ENVIRONMENT_ID, threadId: FIRST },
    snapshot: closedBrowser,
  });
  await userEvent.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");
};
const undoArchive = async (app: App) => {
  await app.threads.getByText("Thread first").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Archive/ }).click();
  await vi.waitFor(() => expect(app.path()).toMatch(/^\/draft\//));
  const undo = () =>
    [...document.querySelectorAll("button")].find(({ textContent }) => /undo/i.test(textContent));
  await vi.waitFor(() => expect(undo()).toBeDefined());
  await act(() => undo()!.click());
};
const openLink = async (app: App) => {
  void app.router.navigate({ href: "/new?prompt=hello" });
};

const goElsewhere = async (app: App) => {
  await vi.waitFor(() => expect(app.isWaiting()).toBe(true));
  await app.threads.getByText("Thread other").first().click();
  await vi.waitFor(() => expect(app.path()).toBe(pathOf("other")));
};

interface Slow {
  readonly name: string;
  readonly start: (app: App) => Promise<void>;
  /** Where the action leads a user who waits for it. */
  readonly leadsTo: RegExp;
  /** Sees that the action has had its answer. */
  readonly isDone: (app: App) => Promise<unknown>;
}
const actions: ReadonlyArray<Slow> = [
  {
    name: "a new project",
    start: createProject,
    leadsTo: /^\/draft\//,
    isDone: () => expect.element(page.getByText("Created made")).toBeVisible(),
  },
  {
    name: "a link to a new thread",
    start: openLink,
    leadsTo: /^\/draft\//,
    // This one queues behind the link's own request.
    isDone: () =>
      runAtomCommand(appAtomRegistry, projectEnvironment.openScratch, {
        environmentId: ENVIRONMENT_ID,
        input: {},
      }),
  },
  {
    name: "a closed browser that opens again",
    start: reopenBrowser,
    leadsTo: new RegExp(`${FIRST}$`),
    isDone: () => vi.waitFor(() => expect(useClosedViewStore.getState().entries).toEqual([])),
  },
  {
    name: "a thread that comes back from the archive",
    start: undoArchive,
    leadsTo: new RegExp(`${FIRST}$`),
    isDone: () => act(() => new Promise((resolve) => queueMicrotask(() => resolve(undefined)))),
  },
];

it.each(actions)("leaves the user where they went during $name", async (action) => {
  const app = await openApp();
  await using _app = app.stack;
  await action.start(app);
  if (action.start === createProject) {
    await vi.waitFor(() => expect(app.isWaiting()).toBe(true));
    await closePalette();
  }
  await goElsewhere(app);
  const drafts = Object.keys(useComposerDraftStore.getState().draftThreadsByThreadKey);
  await app.answer();
  await action.isDone(app);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  expect(app.path()).toBe(pathOf("other"));
  expect(Object.keys(useComposerDraftStore.getState().draftThreadsByThreadKey)).toEqual(drafts);
});

it.each(actions)("opens what a user waits for: $name", async (action) => {
  const app = await openApp();
  await using _app = app.stack;
  await action.start(app);
  await vi.waitFor(() => expect(app.isWaiting()).toBe(true));
  await app.answer();
  await vi.waitFor(() => expect(app.path()).toMatch(action.leadsTo));
});

it("offers a web link again that the user left before its thread was ready", async () => {
  let deliver: ((url: string) => void) | undefined;
  const app = await openApp({
    webLinks: {
      onOpen: (listener: (url: string) => void) => {
        deliver = listener;
        return () => undefined;
      },
      setReady: () => quiet,
    },
  });
  await using _app = app.stack;
  await vi.waitFor(() => expect(deliver).toBeDefined());
  deliver!("https://example.org/page");
  await goElsewhere(app);
  await app.answer();
  await expect.element(page.getByText("The link is still waiting")).toBeVisible();
  expect(app.path()).toBe(pathOf("other"));
  await page.getByRole("button", { name: "Open link" }).click();
  await vi.waitFor(() => expect(app.path()).toMatch(/^\/draft\//));
});

it("adds a folder's project without taking the user to it once they went elsewhere", async () => {
  let ask: ((request: DesktopAppActivationRequest) => void) | undefined;
  const complete = vi.fn(async (_response: unknown) => undefined);
  const app = await openApp({
    appActivation: {
      onRequest: (listener: (request: DesktopAppActivationRequest) => void) => {
        ask = listener;
        return () => undefined;
      },
      setReady: () => quiet,
      complete,
    },
  });
  await using _app = app.stack;
  await vi.waitFor(() => expect(ask).toBeDefined());
  ask!({
    version: DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
    requestId: "folder",
    type: "open-workspace",
    platform: "linux",
    workspaceRoot: "/workspace/folder",
  });
  await goElsewhere(app);
  await app.answer();
  await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce());
  expect(complete.mock.calls[0]![0]).toMatchObject({ ok: false, code: "thread-open-failed" });
  expect(app.path()).toBe(pathOf("other"));
});
