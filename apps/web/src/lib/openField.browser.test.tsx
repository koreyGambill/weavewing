import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import { executeAtomQuery } from "@weave/client-runtime/state/runtime";
import { isMacPlatform } from "@weave/shared/keybindings";
import {
  type AuthEnvironmentScope,
  AuthFilesystemReadScope,
  AuthStandardClientScopes,
  ProjectId,
  WEAVE_PROJECT_FILE_NAME,
  WS_METHODS,
} from "@weave/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { dispatchCommandPalette } from "~/commandPaletteStore";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import "~/index.css";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession } from "~/state/session";
import { getRouter } from "~/router";
import { typeAhead } from "~/lib/typeAhead";
import { installChatRouteCommands } from "~/shortcuts/chatRouteCommands";
import { installCommandPaletteCommands } from "~/shortcuts/commandPaletteCommands";
import {
  answerRpc,
  emitProject,
  holdSession,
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

const HALF = "half a message";
/** Searches that are answered at once; every other one waits for `giveHits`. */
const EARLIER = ["tes", "run"];
const fileFor = (query: string) => (EARLIER.includes(query) ? "src/earlier.ts" : "src/train.ts");
const MOD = isMacPlatform(navigator.platform) ? 4 : 2;
const SHIFT = 8;
const SCRATCH_ID = ProjectId.make("scratch");

interface Key {
  readonly key: string;
  readonly code: string;
  readonly windowsVirtualKeyCode: number;
  readonly modifiers?: number;
  readonly text?: string;
}
const letter = (key: string): Key => ({
  key,
  code: `Key${key.toUpperCase()}`,
  windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0),
  text: key,
});
const chord = (key: string, modifiers: number): Key => {
  const { text: _text, ...rest } = letter(key);
  return { ...rest, modifiers };
};
const BACKSPACE: Key = { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 };
const ESCAPE: Key = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 };
const ENTER: Key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" };

/** Sends real key presses that do not wait for one another, as fast fingers do. */
const press = (keys: ReadonlyArray<Key>) =>
  Promise.all(
    keys.flatMap((key) => [
      cdp().send("Input.dispatchKeyEvent", { type: key.text ? "keyDown" : "rawKeyDown", ...key }),
      cdp().send("Input.dispatchKeyEvent", { ...key, type: "keyUp" }),
    ]),
  );

/** A thread with a half-written message under the cursor. */
async function openThread(
  slowdown: number,
  {
    scopes,
    projectId,
  }: { readonly scopes?: ReadonlyArray<AuthEnvironmentScope>; readonly projectId?: ProjectId } = {},
) {
  await using stack = new AsyncDisposableStack();
  const size = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(size.width, size.height));
  await page.viewport(1280, 800);
  useRightPanelStore.setState({ byThreadKey: {} });
  const drafts = useComposerDraftStore.getState();
  stack.defer(() => {
    useComposerDraftStore.setState(drafts, true);
  });
  stack.use(
    installFakeEnvironment(
      [
        { ...threadWithHistory("keys", 2), ...(projectId ? { projectId } : {}) },
        threadWithHistory("training", 1),
      ],
      {
        threadFind: true,
        ...(scopes ? { scopes } : {}),
        scratchWorkspaceRoot: "/workspace/scratch",
        extraProjects: [{ id: SCRATCH_ID, title: "scratch" }],
      },
    ),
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
  const searchedFor: string[] = [];
  let giveHits = () => {};
  const hits = new Promise<void>((resolve) => {
    giveHits = resolve;
  });
  const onHits = <A,>(answer: A) => Effect.promise(() => hits).pipe(Effect.as(answer));
  stack.use(
    answerRpc(WS_METHODS.projectsSearchEntries, ({ query }: { readonly query: string }) =>
      (searchedFor.push(query), EARLIER.includes(query) ? Effect.succeed : onHits)({
        entries: [{ path: fileFor(query), kind: "file" }],
        truncated: false,
      }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.projectsSearchContents, ({ query }: { readonly query: string }) =>
      (searchedFor.push(query), EARLIER.includes(query) ? Effect.succeed : onHits)({
        matches: [{ path: fileFor(query), lineNumber: 3, lineContent: "hit", matchRanges: [] }],
        truncated: false,
      }),
    ),
  );
  let prepareNewThread = () => {};
  const defaultFolder = new Promise<{ readonly projectId: ProjectId }>((resolve) => {
    prepareNewThread = () => resolve({ projectId: SCRATCH_ID });
  });
  stack.use(answerRpc(WS_METHODS.projectsEnsureScratch, () => Effect.promise(() => defaultFolder)));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/keys`] }));
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  stack.defer(installCommandPaletteCommands(router));
  stack.defer(installChatRouteCommands(router));
  const box = page.getByTestId("composer-editor");
  await expect.element(box).toBeVisible();
  (box.element() as HTMLElement).focus();
  await userEvent.keyboard(HALF);
  await expect.element(box).toHaveTextContent(HALF);

  const reachedPage: string[] = [];
  let wordAtEnter: string | undefined;
  const listening = new AbortController();
  stack.defer(() => listening.abort());
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.ctrlKey || event.metaKey) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
        if (event.key === "Enter") wordAtEnter = event.target.value;
      } else reachedPage.push(event.key);
    },
    { capture: true, signal: listening.signal },
  );
  await cdp().send("Emulation.setCPUThrottlingRate", { rate: slowdown });
  stack.defer(async () => {
    await cdp().send("Emulation.setCPUThrottlingRate", { rate: 1 });
  });
  return {
    stack: stack.move(),
    router,
    box,
    reachedPage,
    /** A new thread in the default folder waits for this. */
    prepareNewThread,
    /** The file and project searches wait for this. */
    giveHits,
    searchedFor: () => searchedFor,
    openFiles: () =>
      Object.values(useRightPanelStore.getState().byThreadKey).flatMap(({ surfaces }) =>
        surfaces.flatMap((surface) => (surface.kind === "file" ? [surface.relativePath] : [])),
      ),
    wordAtEnter: () => wordAtEnter,
    /** What is written and unsent. Sending empties the message box. */
    unsent: () =>
      Object.values(useComposerDraftStore.getState().draftsByThreadKey).map(({ prompt }) => prompt),
  };
}

/** Types fast into a project search that cannot take it, over a half-written message. */
async function typeIntoDisabledSearch(app: Awaited<ReturnType<typeof openThread>>) {
  const reachedSearch: string[] = [];
  const listening = new AbortController();
  app.stack.defer(() => listening.abort());
  window.addEventListener(
    "keydown",
    ({ key, target }) => {
      if (target instanceof Element && target.closest("[data-command-palette]"))
        reachedSearch.push(key);
    },
    { capture: true, signal: listening.signal },
  );
  await press([chord("f", MOD | SHIFT), ...[..."ab"].map(letter), ENTER]);
  await vi.waitFor(() => expect([...reachedSearch, ...app.reachedPage].at(-1)).toBe("Enter"));
  await expect.element(searchField()).toBeDisabled();
  expect(reachedSearch).toEqual(["a", "b", "Enter"]);
  expect(app.unsent()).toContain(HALF);
}
const searchField = () => page.getByRole("dialog").getByRole("combobox");

// First in this file: once the app knows what it may do, it never asks as at a start again.
it("keeps what is typed while it is unclear whether files may be searched", async () => {
  using rights = holdSession();
  const app = await openThread(1);
  await using _app = app.stack;
  await press([chord("f", MOD | SHIFT), ...[..."early"].map(letter), ENTER]);
  await vi.waitFor(() => expect(app.wordAtEnter()).toBe("early"));
  expect(app.reachedPage).toEqual([]);
  expect(app.unsent()).toContain(HALF);
  rights[Symbol.dispose]();
  app.giveHits();
  await vi.waitFor(() => expect(app.openFiles()).toEqual(["src/train.ts"]));
  expect(app.unsent()).toContain(HALF);
});

it("keeps keys from the message without the right to search files", async () => {
  // The session outlives a test in the app's registry, so it is read again on both sides of this one.
  const readSession = async () => {
    await act(() =>
      executeAtomQuery(appAtomRegistry, environmentSession.sessionStateAtom(ENVIRONMENT_ID), {
        refresh: true,
      }),
    );
  };
  await using after = new AsyncDisposableStack();
  after.defer(readSession);
  const app = await openThread(1, {
    scopes: AuthStandardClientScopes.filter((scope) => scope !== AuthFilesystemReadScope),
  });
  await using _app = app.stack;
  await readSession();
  await typeIntoDisabledSearch(app);
  // The first Escape leads back to the command list, the second one closes it.
  await press([ESCAPE]);
  await expect.element(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  await press([ESCAPE]);
  await expect.element(app.box).toHaveFocus();
});

it("keeps keys from the message while the thread's project is unknown", async () => {
  const projectId = ProjectId.make("late");
  const app = await openThread(1, { projectId });
  await using _app = app.stack;
  await typeIntoDisabledSearch(app);
  await act(() => emitProject({ id: projectId, workspaceRoot: "/workspace/late" }));
  await expect.element(searchField()).toBeEnabled();
  await expect.element(searchField()).toHaveFocus();
  await press([letter("c")]);
  await expect.element(searchField()).toHaveValue("c");
  expect(app.unsent()).toContain(HALF);
});

it("sends the message with an Enter that reaches it", async () => {
  const app = await openThread(1);
  await using _app = app.stack;
  await press([ENTER]);
  await vi.waitFor(() => expect(app.unsent()).not.toContain(HALF));
  expect(app.reachedPage).toEqual(["Enter"]);
});

it.each(
  [
    { name: "search", open: chord("k", MOD) },
    { name: "command palette", open: chord("p", MOD) },
    { name: "project search", open: chord("f", MOD | SHIFT) },
    { name: "find in the thread", open: chord("f", MOD) },
    { name: "model picker", open: chord("m", MOD | SHIFT) },
  ].flatMap((field) => [
    { ...field, slowdown: 1 },
    { ...field, slowdown: 4 },
  ]),
)(
  "types a word and Enter into the $name, never into the message, at $slowdown× slowdown",
  async ({ open, slowdown }) => {
    const app = await openThread(slowdown);
    await using _app = app.stack;
    await press([open, ...[..."trainx"].map(letter), BACKSPACE, ENTER]);
    await vi.waitFor(() => expect(app.wordAtEnter() ?? app.reachedPage.at(-1)).toBeDefined());
    expect(app.reachedPage).toEqual([]);
    expect(app.wordAtEnter()).toBe("train");
    expect(app.unsent()).toContain(HALF);
  },
);

it("opens the thread that a word typed right after the shortcut finds", async () => {
  const app = await openThread(4);
  await using _app = app.stack;
  await press([chord("k", MOD), ...[..."training"].map(letter), ENTER]);
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/training`),
  );
  expect(app.unsent()).toContain(HALF);
});

it("closes the search again with Escape right after the shortcut, and writes on", async () => {
  const app = await openThread(4);
  await using _app = app.stack;
  await press([chord("k", MOD), ESCAPE]);
  await expect.element(page.getByRole("dialog", { name: "Search" })).not.toBeInTheDocument();
  await expect.element(app.box).toHaveFocus();
  await userEvent.keyboard("!");
  await expect.element(app.box).toHaveTextContent(`${HALF}!`);
});

it("takes a word from an input method right after the shortcut", async () => {
  const app = await openThread(4);
  await using _app = app.stack;
  await Promise.all([
    press([chord("k", MOD)]),
    cdp().send("Input.imeSetComposition", { text: "けん", selectionStart: 2, selectionEnd: 2 }),
    cdp().send("Input.insertText", { text: "検索" }),
  ]);
  await expect.element(page.getByRole("dialog").getByRole("combobox")).toHaveValue("検索");
  await expect.element(app.box).toHaveTextContent(HALF);
});

it.each([
  { name: "New thread", open: chord("n", MOD), end: [ENTER] },
  // Nothing holds this one back, so an Enter could already belong to the new thread and send.
  { name: "New thread in this project", open: chord("n", MOD | SHIFT), end: [] },
])("keeps what is typed right after $name for the new thread", async ({ open, end }) => {
  const app = await openThread(4);
  await using _app = app.stack;
  await press([open, ...[..."newx"].map(letter), BACKSPACE, ...end]);
  if (end.length > 0) await vi.waitFor(() => expect(app.wordAtEnter()).toBe("new"));
  expect(app.unsent()).toContain(HALF);
  app.prepareNewThread();
  await vi.waitFor(() => expect(app.router.state.location.pathname).toMatch(/^\/draft\//));
  const written = () => app.box.query()?.textContent;
  await expect.poll(written).toBe("new");
  await expect.element(app.box).toHaveFocus();
  await userEvent.keyboard("er");
  await expect.poll(written).toBe("newer");
  expect(app.unsent()).toContain(HALF);
});

it("takes a word from an input method for the new thread", async () => {
  const app = await openThread(4);
  await using _app = app.stack;
  await Promise.all([
    press([chord("n", MOD)]),
    cdp().send("Input.imeSetComposition", { text: "けん", selectionStart: 2, selectionEnd: 2 }),
    cdp().send("Input.insertText", { text: "検索" }),
  ]);
  app.prepareNewThread();
  await expect.poll(() => app.box.query()?.textContent).toBe("検索");
  expect(app.unsent()).toContain(HALF);
});

it("gives the message box the keyboard back when no new thread comes", async () => {
  const app = await openThread(1);
  await using _app = app.stack;
  let giveUp = () => {};
  typeAhead(
    new Promise<void>((resolve) => {
      giveUp = resolve;
    }),
  );
  await press([letter("x"), ENTER]);
  await vi.waitFor(() => expect(app.wordAtEnter()).toBe("x"));
  giveUp();
  await expect.element(app.box).toHaveFocus();
  await userEvent.keyboard("!");
  await expect.element(app.box).toHaveTextContent(`${HALF}!`);
});

it.each([
  { list: "just opening", isOpen: false },
  { list: "already open", isOpen: true },
])("runs the command that a fast word finds, with the palette $list", async ({ isOpen }) => {
  const app = await openThread(4);
  await using _app = app.stack;
  if (isOpen) {
    await press([chord("p", MOD)]);
    await expect.element(page.getByRole("option").first()).toBeVisible();
  }
  await press([...(isOpen ? [] : [chord("p", MOD)]), ...[..."usage"].map(letter), ENTER]);
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe("/usage"));
});

it("runs nothing when a fast word finds no command", async () => {
  const app = await openThread(4);
  await using _app = app.stack;
  await press([chord("p", MOD)]);
  await expect.element(page.getByRole("option").first()).toBeVisible();
  await press([..."qzvx"].map(letter).concat(ENTER));
  await vi.waitFor(() => expect(app.wordAtEnter()).toBe("qzvx"));
  await expect.element(page.getByText(/^No matching commands/)).toBeVisible();
  await expect.element(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  await expect.element(page.getByRole("dialog").getByRole("combobox")).toHaveValue("qzvx");
});

it("picks the model that a fast word finds", async () => {
  const app = await openThread(4);
  await using _app = app.stack;
  await press([chord("m", MOD | SHIFT), ...[..."gpt55"].map(letter), ENTER]);
  await expect.element(page.getByRole("button", { name: "GPT-5.5" }).first()).toBeVisible();
});

// The app remembers a search beyond its test, and one left unanswered is never asked again. So the
// tests below type words that no other test here types.
const SEARCHES = [
  { name: "file search", mode: "files" },
  { name: "project search", mode: "content" },
] as const;

it.each(SEARCHES)(
  "opens the first hit of the $name for an Enter that came first",
  async ({ mode }) => {
    const app = await openThread(1);
    await using _app = app.stack;
    await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode }));
    await press([..."first"].map(letter).concat(ENTER));
    await vi.waitFor(() => expect(app.wordAtEnter()).toBe("first"));
    expect(app.openFiles()).toEqual([]);
    app.giveHits();
    await vi.waitFor(() => expect(app.openFiles()).toEqual(["src/train.ts"]));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  },
);

it.each(SEARCHES)("forgets an Enter in the $name once the text changes", async ({ mode }) => {
  const app = await openThread(1);
  await using _app = app.stack;
  await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode }));
  await press([...[..."chang"].map(letter), ENTER, letter("e")]);
  await vi.waitFor(() => expect(app.wordAtEnter()).toBe("chang"));
  app.giveHits();
  await expect.element(page.getByRole("dialog").getByText("train.ts").first()).toBeVisible();
  expect(app.openFiles()).toEqual([]);
});

it("marks the command that Enter runs, and moves on at the first arrow", async () => {
  const app = await openThread(1);
  await using _app = app.stack;
  await press([chord("p", MOD), ...[..."new"].map(letter)]);
  const option = (index: number) => page.getByRole("option").nth(index);
  await expect.element(option(1)).toBeVisible();
  await expect.element(option(0)).toHaveAttribute("data-highlighted");
  await press([{ key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 }]);
  await expect.element(option(1)).toHaveAttribute("data-highlighted");
  await expect.element(option(0)).not.toHaveAttribute("data-highlighted");
});

// The app remembers answers, so each run has a word of its own.
const WORDS = [
  { earlier: "tes", last: "t", slowdown: 1 },
  { earlier: "run", last: "s", slowdown: 4 },
];
it.each(SEARCHES.flatMap((search) => WORDS.map((word) => ({ ...search, ...word }))))(
  "opens only the new hit when Enter follows one more letter in the $name, at $slowdown× slowdown",
  async ({ mode, earlier, last, slowdown }) => {
    const app = await openThread(slowdown);
    await using _app = app.stack;
    const { openFile } = useRightPanelStore.getState();
    const opened: string[] = [];
    useRightPanelStore.setState({
      openFile: (ref, path, reveal) => {
        opened.push(path);
        openFile(ref, path, reveal);
      },
    });
    app.stack.defer(() => {
      useRightPanelStore.setState({ openFile });
    });
    await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode }));
    await press([...earlier].map(letter));
    const earlierHit = page.getByRole("dialog").getByText("earlier.ts").first();
    await expect.element(earlierHit).toBeVisible();

    await press([letter(last), ENTER]);
    await vi.waitFor(() => expect(app.wordAtEnter()).toBe(earlier + last));
    // The old hit would open with the key itself or in the frames after it.
    await vi.waitFor(() => expect(app.searchedFor()).toContain(earlier + last));
    expect(opened).toEqual([]);

    app.giveHits();
    await vi.waitFor(() => expect(opened).toEqual(["src/train.ts"]));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(opened).toEqual(["src/train.ts"]);
  },
);

it.each([
  { list: "just opening", isOpen: false },
  { list: "already open", isOpen: true },
])("runs the command that a fast arrow reached, with the palette $list", async ({ isOpen }) => {
  const app = await openThread(4);
  await using _app = app.stack;
  if (isOpen) {
    await press([chord("p", MOD)]);
    await expect.element(page.getByRole("option").first()).toBeVisible();
  }
  const down: Key = { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 };
  await press([...(isOpen ? [] : [chord("p", MOD)]), ...[..."usage"].map(letter), down, ENTER]);
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).not.toBe(`/${ENVIRONMENT_ID}/keys`),
  );
  // The first row opens Usage, the second a setting with that word.
  expect(app.router.state.location.pathname).toMatch(/^\/settings\//);
});
