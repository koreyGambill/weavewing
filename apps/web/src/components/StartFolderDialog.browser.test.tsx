import { createMemoryHistory } from "@tanstack/react-router";
import {
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  WEAVE_PROJECT_FILE_NAME,
  WS_METHODS,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import "~/index.css";
import { askForStartFolder, closeStartFolderQuestion } from "~/lib/startFolder";
import { newProjectId } from "~/lib/utils";
import { getRouter } from "~/router";
import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  setFakeServerSettings,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { StartNewThread } from "./StartNewThread";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock("~/lib/utils", { spy: true });

// The fake server knows this project from the start, as it does not add one on request.
const MADE = ProjectId.make("made");

const HIDDEN = ProjectId.make("hidden");

/**
 * The app of somebody without threads, whose default folder does or does not exist. The server takes
 * a chosen folder, or refuses it as it does a Git checkout.
 */
async function openEmptyApp(options: {
  readonly folderExists: boolean;
  readonly refusesFolder?: boolean;
  /** The default folder's entry, which is a project of its own unless it has the shared name. */
  readonly title?: string;
}) {
  const { title = "No project" } = options;
  // The fake server puts each project in a folder of its own name.
  const code = `/workspace/${title}`;
  await using stack = new AsyncDisposableStack();
  const settings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(settings));
  const drafts = useComposerDraftStore.getState();
  stack.defer(() => {
    useComposerDraftStore.setState(drafts, true);
  });
  stack.defer(closeStartFolderQuestion);
  await page.viewport(1280, 800);
  vi.mocked(newProjectId).mockReturnValue(MADE);
  stack.use(
    installFakeEnvironment([], {
      scratchWorkspaceRoot: options.folderExists ? code : "/workspace/hidden",
      legacyScratchWorkspaceRoot: "/workspace/hidden",
      homeDirectory: "/workspace",
      extraProjects: [
        { id: MADE, title },
        { id: HIDDEN, title: "hidden" },
      ],
    }),
  );
  const mutate = vi.fn((_input: unknown): Effect.Effect<unknown> =>
    Effect.succeed({ sequence: 1 }),
  );
  stack.use(answerRpc(WS_METHODS.projectsMutate, mutate as never));
  stack.use(
    answerRpc(WS_METHODS.projectsEnsureScratch, () =>
      Effect.succeed({ projectId: options.folderExists ? MADE : HIDDEN }),
    ),
  );
  const launches: unknown[] = [];
  stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, ((input: unknown) => {
      launches.push(input);
      return Effect.interrupt;
    }) as never),
  );
  const saved: string[] = [];
  const saveSettings = (input: { readonly patch: { readonly scratchStartDirectory: string } }) =>
    Effect.sync(() => {
      const { scratchStartDirectory } = input.patch;
      saved.push(scratchStartDirectory);
      setFakeServerSettings(
        { scratchStartDirectory },
        undefined,
        options.refusesFolder ? {} : { scratchWorkspaceRoot: code },
      );
      return { ...DEFAULT_SERVER_SETTINGS, scratchStartDirectory };
    });
  stack.use(answerRpc(WS_METHODS.serverUpdateSettings, saveSettings as never));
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
  const router = getRouter(createMemoryHistory({ initialEntries: ["/settings/about"] }));
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await router.navigate({ to: "/" });
  const list = page.getByRole("navigation", { name: "Threads" });
  return { stack: stack.move(), router, list, mutate, saved, launches };
}

const question = () => page.getByRole("dialog", { name: "Where should new threads work?" });

it("asks once for a folder, makes it the default and opens a thread to type in", async () => {
  const app = await openEmptyApp({ folderExists: false });
  await using _app = app.stack;
  await userEvent.click(app.list.getByRole("button", { name: "Start new thread" }));
  await expect.element(question().getByText("~/code")).toBeVisible();
  // One computer is no choice.
  await expect.element(question().getByRole("combobox")).not.toBeInTheDocument();

  await userEvent.click(question().getByRole("button", { name: "Start here" }));
  await expect.element(question()).not.toBeInTheDocument();
  expect(app.mutate.mock.calls[0]![0]).toMatchObject({
    workspaceRoot: "~/code",
    createWorkspaceRootIfMissing: true,
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  await userEvent.keyboard("hello");
  await expect.element(editor).toHaveTextContent("hello");
  await expect
    .element(page.getByRole("heading", { name: "What should we work on?" }))
    .toBeVisible();
  // The computer keeps it for every device, and nothing names a project.
  expect(app.saved).toEqual(["~/code"]);
  expect(getClientSettings().defaultProject).toBeNull();
  await expect
    .element(
      page
        .getByRole("navigation", { name: "Thread breadcrumb" })
        .getByRole("button", { name: /^New thread in / }),
    )
    .not.toBeInTheDocument();
});

it("keeps a folder on this device that its computer refuses", async () => {
  const app = await openEmptyApp({ folderExists: false, refusesFolder: true });
  await using _app = app.stack;
  await userEvent.click(app.list.getByRole("button", { name: "Start new thread" }));
  await userEvent.click(question().getByRole("button", { name: "Start here" }));
  await vi.waitFor(
    () =>
      expect(getClientSettings().defaultProject).toEqual({
        environmentId: ENVIRONMENT_ID,
        projectId: MADE,
      }),
    { timeout: 8_000 },
  );
  // The computer's own setting is as it was.
  expect(app.saved.at(-1)).toBe(DEFAULT_SERVER_SETTINGS.scratchStartDirectory);
});

it("asks before the first message goes to a folder nobody chose, then sends it", async () => {
  const app = await openEmptyApp({ folderExists: false });
  await using _app = app.stack;
  await expect.element(page.getByRole("button", { name: "No folder chosen yet" })).toBeVisible();
  await expect.element(page.getByText("/workspace/hidden")).not.toBeInTheDocument();
  // Nothing says yet whether the folder has a repository, so no branch is offered.
  await expect.element(page.getByText("Current checkout")).not.toBeInTheDocument();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("fix the build{Enter}");
  await expect.element(question()).toBeVisible();

  // Closed without an answer, nothing goes out and the text stays.
  await userEvent.keyboard("{Escape}");
  await expect.element(question()).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("fix the build");
  expect(app.launches).toEqual([]);

  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await userEvent.click(question().getByRole("button", { name: "Start here" }));
  await vi.waitFor(
    () => {
      const sent = JSON.stringify(app.launches);
      expect(sent).toContain("fix the build");
      expect(sent).toContain(`"projectId":"${MADE}"`);
      expect(sent).not.toContain(HIDDEN);
    },
    { timeout: 8_000 },
  );
  await expect.element(question()).not.toBeInTheDocument();
  await expect.element(editor).toHaveFocus();
});

it("opens the thread without a question where the folder exists", async () => {
  const app = await openEmptyApp({ folderExists: true });
  await using _app = app.stack;
  await userEvent.click(app.list.getByRole("button", { name: "Start new thread" }));
  await vi.waitFor(() => expect(app.router.state.location.pathname).toMatch(/^\/draft\//), {
    timeout: 10_000,
  });
  await expect.element(question()).not.toBeInTheDocument();
  expect(app.mutate).not.toHaveBeenCalled();
  // The app had opened that empty thread by itself already, so nothing else would do this.
  await expect.element(page.getByTestId("composer-editor")).toHaveFocus();
  // The current thread is in the default folder, so both header buttons name that folder.
  await expect
    .poll(() => page.getByRole("button", { name: "New thread in ~/code" }).elements().length)
    .toBe(2);
});

it("hands over to the folder search for another folder", async () => {
  const app = await openEmptyApp({ folderExists: false });
  await using _app = app.stack;
  await userEvent.click(app.list.getByRole("button", { name: "Start new thread" }));
  await userEvent.click(question().getByRole("button", { name: "Choose another folder" }));
  await expect.element(question()).not.toBeInTheDocument();
  await expect.element(page.getByRole("combobox").last()).toHaveValue("/workspace/");
  await expect.element(page.getByText("Folders", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: /^Use this folder/ })).toBeVisible();

  // The chosen folder is only the place for new threads, as with "Start here".
  await userEvent.keyboard("Pictures{Enter}");
  await expect.element(page.getByTestId("composer-editor")).toHaveFocus();
  expect(app.mutate.mock.calls[0]![0]).toMatchObject({
    title: "No project",
    workspaceRoot: "/workspace/Pictures",
  });
  expect(app.saved).toHaveLength(1);
  await expect
    .element(page.getByRole("heading", { name: "What should we work on?" }))
    .toBeVisible();
  await expect.element(page.getByText("Use default place")).not.toBeInTheDocument();
});

it("offers no way to the default place from a project that is in it", async () => {
  const app = await openEmptyApp({ folderExists: true, title: "Photos" });
  await using _app = app.stack;
  await userEvent.click(app.list.getByRole("button", { name: "Start new thread" }));
  await expect.element(page.getByRole("heading", { name: "Photos" })).toBeVisible();
  await expect.element(page.getByText("Use default place")).not.toBeInTheDocument();
});

it("says why instead of offering a thread to a connection that can only read", async () => {
  await using screen = await render(
    <StartNewThread readiness="read-only" onStart={() => {}} offersFolder />,
  );
  await expect
    .element(screen.getByText("This connection can view threads but not start them."))
    .toBeVisible();
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
});

/** Types a first message and presses Send, which brings up the question. */
async function sendFirstMessage() {
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByRole("button", { name: "No folder chosen yet" })).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("fix the build{Enter}");
  await expect.element(question()).toBeVisible();
  return editor;
}
const startHere = () => userEvent.click(question().getByRole("button", { name: "Start here" }));
const expectSentOnce = (app: Awaited<ReturnType<typeof openEmptyApp>>) =>
  vi.waitFor(
    () => {
      expect(app.launches).toHaveLength(1);
      expect(JSON.stringify(app.launches)).toContain("fix the build");
    },
    { timeout: 8_000 },
  );

it("keeps the text after a try that failed, and sends it with the next", async () => {
  const app = await openEmptyApp({ folderExists: false });
  await using _app = app.stack;
  const editor = await sendFirstMessage();
  app.mutate.mockImplementationOnce(() => Effect.die(new Error("The disk is full.")) as never);
  await startHere();
  await expect.element(question().getByRole("alert")).toBeVisible();
  await expect.element(editor).toHaveTextContent("fix the build");
  expect(app.launches).toEqual([]);

  await startHere();
  await expectSentOnce(app);
});

it("goes on with a folder that an earlier try had made already", async () => {
  const app = await openEmptyApp({ folderExists: false });
  await using _app = app.stack;
  // The entry of this folder is there, so asking for it again would be refused.
  setFakeServerSettings({ scratchStartDirectory: "~/No project" });
  await sendFirstMessage();
  await expect.element(question().getByText("~/No project")).toBeVisible();
  await startHere();
  await expectSentOnce(app);
  expect(app.mutate).not.toHaveBeenCalled();
});

it("sends nothing once the question is closed while it still starts", async () => {
  const app = await openEmptyApp({ folderExists: false });
  await using _app = app.stack;
  const editor = await sendFirstMessage();
  let finish: () => void = () => {};
  const made = new Promise<void>((resolve) => (finish = resolve));
  app.mutate.mockImplementationOnce(() =>
    Effect.promise(() => made).pipe(Effect.as({ sequence: 1 })),
  );
  await startHere();
  await userEvent.keyboard("{Escape}");
  await expect.element(question()).not.toBeInTheDocument();
  finish();
  // Asked and answered anew, exactly one message goes out: the late answer sent none.
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await expect.element(question()).toBeVisible();
  expect(app.saved).toEqual([]);
  expect(app.launches).toEqual([]);
  await startHere();
  await expectSentOnce(app);
});

it("changes nothing on a computer whose folder is in use, and says when the thread fails", async () => {
  const app = await openEmptyApp({ folderExists: true });
  await using _app = app.stack;
  await expect.element(app.list.getByRole("button", { name: "Start new thread" })).toBeVisible();
  askForStartFolder({
    environmentId: ENVIRONMENT_ID,
    onChosen: () => Promise.reject(new Error("The connection was lost.")),
  });
  await expect.element(question().getByText("~/code")).toBeVisible();
  await startHere();
  await expect.element(page.getByText("The connection was lost.").first()).toBeVisible();
  expect(app.mutate).not.toHaveBeenCalled();
  expect(app.saved).toEqual([]);
});
