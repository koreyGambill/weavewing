import { createMemoryHistory } from "@tanstack/react-router";
import { ProjectId, WEAVE_PROJECT_FILE_NAME, WS_METHODS } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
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
import { closeStartFolderQuestion } from "~/lib/startFolder";
import { newProjectId } from "~/lib/utils";
import { getRouter } from "~/router";
import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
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

/** The app of somebody without threads, whose default folder does or does not exist. */
async function openEmptyApp(options: { readonly folderExists: boolean }) {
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
      scratchWorkspaceRoot: options.folderExists ? "/home/me/code" : "/data/scratch",
      legacyScratchWorkspaceRoot: "/data/scratch",
      extraProjects: [{ id: MADE, title: "code" }],
    }),
  );
  const mutate = vi.fn((_input: unknown) => Effect.succeed({ sequence: 1 }));
  stack.use(answerRpc(WS_METHODS.projectsMutate, mutate as never));
  const ensured = vi.fn(() => Effect.succeed({ projectId: MADE }));
  stack.use(answerRpc(WS_METHODS.projectsEnsureScratch, ensured));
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
  return { stack: stack.move(), router, list, mutate };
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
  expect(getClientSettings().defaultProject).toEqual({
    environmentId: ENVIRONMENT_ID,
    projectId: MADE,
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  await userEvent.keyboard("hello");
  await expect.element(editor).toHaveTextContent("hello");
  await expect
    .element(page.getByRole("heading", { name: "What should we work on?" }))
    .toBeVisible();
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
});

it("hands over to the folder search for another folder", async () => {
  const app = await openEmptyApp({ folderExists: false });
  await using _app = app.stack;
  await userEvent.click(app.list.getByRole("button", { name: "Start new thread" }));
  await userEvent.click(question().getByRole("button", { name: "Choose another folder" }));
  await expect.element(question()).not.toBeInTheDocument();
  await expect.element(page.getByRole("combobox").last()).toHaveValue("~/");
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
