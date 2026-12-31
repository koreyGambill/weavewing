import { EnvironmentId, ThreadId, type ProjectReadFileResult } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { cloneElement, StrictMode, useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../../test/render";
import appCss from "~/index.css?inline";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { isMacPlatform } from "~/lib/utils";
import {
  createWorkspaceFocusController,
  startWorkspaceFocus,
  workspaceAreaProps,
} from "~/lib/workspaceFocus";

const state = vi.hoisted(() => ({
  file: null as ProjectReadFileResult | null,
  os: "linux" as "linux" | "linuxTcsh" | "windows" | null,
  launchTerminal: vi.fn(),
  writeToTerminal: vi.fn(),
  readError: null as { failure: string; operation?: string; message: string } | null,
  optimistic: null as ProjectReadFileResult | null,
  writeFile: vi.fn(),
  canWrite: true,
  assetUrl: { _tag: "Loading" } as import("~/assets/assetUrls").AssetUrlState,
  mintUrl: vi.fn<() => Promise<string | null>>(),
  openInBrowser: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
}));

vi.mock(import("@weave/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: ((_registry: unknown, _command: unknown, request: unknown) =>
    state.writeFile(request)) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: (_environmentId, scope) => scope !== "filesystem:write" || state.canWrite,
}));
vi.mock(import("~/state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.writeFile) as never,
}));
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const configs = {
    linux: Atom.make({
      environment: { platform: { os: "linux", terminalShell: "posix" }, capabilities: {} },
      settings: {},
    }),
    linuxTcsh: Atom.make({
      environment: { platform: { os: "linux", terminalShell: "other" }, capabilities: {} },
      settings: {},
    }),
    windows: Atom.make({
      environment: { platform: { os: "windows", terminalShell: "powershell" }, capabilities: {} },
      settings: {},
    }),
  };
  const noConfig = Atom.make(null);
  return {
    ...actual,
    primaryServerKeybindingsAtom: Atom.make([]),
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => (state.os ? configs[state.os] : noConfig)) as never,
    },
  };
});
vi.mock(import("../terminal/useThreadTerminalActions"), () => ({
  useThreadTerminalActions: () => ({
    canWrite: () => true,
    allocateTerminalId: () => "vim-test",
    closeTerminalSession: vi.fn(),
    launchTerminal: state.launchTerminal,
    writeToTerminal: state.writeToTerminal,
  }),
}));
vi.mock(import("~/remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenState: () => ({ mode: "local-exec" }) as never,
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }) as never,
}));
vi.mock(import("~/hooks/useTheme"), async (original) => ({
  ...(await original()),
  useRenderedAppearance: () => "dark",
}));
vi.mock(import("~/hooks/useWorkspaceMutationRefresh"), () => ({
  useWorkspaceMutationRefresh: vi.fn(),
}));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => state.mintUrl,
  useAssetUrlState: () => state.assetUrl,
}));
// The Word engine compiles a large WebAssembly bundle; these tests only need the URL it loads.
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentHttpBaseUrl: () => "http://localhost:3773",
}));
vi.mock(import("~/browser/previewRuntime"), async (original) => ({
  ...(await original()),
  usePreviewAvailable: () => true,
}));
vi.mock(import("~/browser/openFileInPreview"), async (original) => ({
  ...(await original()),
  openFileInPreview: state.openInBrowser as never,
}));
vi.mock(import("./OfficeFilePreview"), () => ({
  OfficeFilePreview: ({ src }: { src: string }) => <div data-testid="office-preview">{src}</div>,
}));
vi.mock(import("./FileBreadcrumbs"), () => ({
  FileBreadcrumbs: ({ relativePath }) => <div data-testid="folder-breadcrumb">{relativePath}</div>,
}));
vi.mock(import("./FileBrowserPanel"), () => ({
  default: ({ cwd, onOpenFile }) => (
    <div role="tree" aria-label={cwd}>
      <button type="button" role="treeitem" data-item-path="src/">
        src
      </button>
      <button
        type="button"
        role="treeitem"
        data-item-path="server.ts"
        onClick={() => onOpenFile("server.ts")}
      >
        server.ts
      </button>
    </div>
  ),
}));
vi.mock(import("../DiffWorkerPoolProvider"), () => ({
  DiffWorkerPoolProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock(import("./projectFilesQueryState"), async (original) => ({
  ...(await original()),
  useProjectFileQuery: () => ({
    data: state.file,
    error: state.readError?.message ?? null,
    isPending: false,
    // The panel reads only failure and message; a plain object stands in for the error class.
    readError: state.readError as never,
    isNotFile: false,
    isFile: true,
    refresh: vi.fn(),
  }),
  getProjectFileContents: () => (state.optimistic ?? state.file)?.contents,
  getOptimisticProjectFileQueryData: () => state.optimistic,
  getUnsavedProjectFileQueryData: () => null,
  setProjectFileQueryData: (
    _environmentId: EnvironmentId,
    _cwd: string,
    relativePath: string,
    contents: string,
  ) => {
    state.optimistic = { relativePath, contents, truncated: false, byteLength: contents.length };
  },
  confirmProjectFileQueryData: () => true,
}));

import { dispatchCommandPalette, useCommandPaletteStore } from "~/commandPaletteStore";
import ChatMarkdown from "../ChatMarkdown";
import FilePreviewPanel from "./FilePreviewPanel";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
} from "~/rightPanelStore";
import { getTileGroups } from "~/threadTileLayout";
import { ThreadTileWorkspace } from "../chat/ThreadTileWorkspace";
import { pasteTextToFocusComposer, shouldTypeToFocusComposer } from "../chat/composerFocusRedirect";

const environmentId = EnvironmentId.make("markdown-preview-test");
const threadRef = { environmentId, threadId: ThreadId.make("thread") };
function setup() {
  const keys = ["weave.fileExplorerOpen", "weave.renderMarkdown"];
  const previous = keys.map((key) => localStorage.getItem(key));
  localStorage.setItem(keys[0]!, "false");
  localStorage.setItem(keys[1]!, "true");
  state.canWrite = true;
  state.os = "linux";
  state.launchTerminal.mockReset();
  state.writeToTerminal.mockReset();
  state.file = null;
  state.readError = null;
  state.optimistic = null;
  state.assetUrl = { _tag: "Loading" };
  let mints = 0;
  state.mintUrl.mockReset().mockImplementation(async () => `/assets/report.docx?mint=${++mints}`);
  state.writeFile.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  return {
    [Symbol.dispose]() {
      for (const [index, key] of keys.entries()) {
        const value = previous[index];
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    },
  };
}

function markdownPreview(truncated: boolean, contents = "- [ ] Keep the rest of this file\n") {
  state.file = {
    relativePath: "tasks.md",
    contents,
    byteLength: truncated ? 1_200_000 : contents.length,
    truncated,
  };
  return filePreview("tasks.md");
}

function filePreview(
  relativePath: string | null,
  workspaceMutationId: string | null = null,
  filesRoot?: string,
  onOpenFile: (relativePath: string) => void = vi.fn(),
) {
  return (
    <FilePreviewPanel
      environmentId={environmentId}
      cwd="/workspace"
      filesRoot={filesRoot}
      projectName="Project"
      relativePath={relativePath}
      threadRef={threadRef}
      composerDraftTarget={threadRef}
      keybindings={[]}
      availableEditors={[]}
      openInShortcutEnabled={false}
      revealLine={null}
      revealEndLine={null}
      revealRequestId={0}
      onOpenFile={onOpenFile}
      onNavigateFolder={vi.fn()}
      onOpenFilesTab={vi.fn()}
      folderTrail={undefined}
      onPendingChange={vi.fn()}
      selectedFilePending={false}
      workspaceMutationId={workspaceMutationId}
    />
  );
}

function documentPreview(workspaceMutationId: string, fileRevision: string) {
  state.file = null;
  state.assetUrl = {
    _tag: "Success",
    url: "/assets/report.docx",
    expiresAt: Number.MAX_SAFE_INTEGER,
    fileRevision,
  };
  return filePreview("report.docx", workspaceMutationId);
}

function deepActiveElement() {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

it("offers Vim as the primary folder action without graphical editors", async () => {
  using _settings = setup();
  await using screen = await render(filePreview(null));
  await expect.element(screen.getByRole("tree")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open folder in Vim" })).toBeEnabled();
});

it("shows the browsed root in the breadcrumbs of a re-rooted folder tab", async () => {
  using _settings = setup();
  const root = "/workspace/packages";
  await using screen = await render(filePreview(null, null, root));
  await expect.element(screen.getByRole("tree", { name: root })).toBeVisible();
  await expect.element(screen.getByTestId("folder-breadcrumb")).toHaveTextContent(root);
});

it("passes the Windows working directory only to terminal spawn", async () => {
  using _settings = setup();
  state.os = "windows";
  state.launchTerminal.mockReturnValue({
    terminalId: "vim-test",
    result: Promise.resolve(AsyncResult.success(undefined)),
  });
  state.writeToTerminal.mockResolvedValue(AsyncResult.success(undefined));
  const root = "C:/Work/資料. folder";
  await using screen = await render(filePreview(null, null, root));
  await userEvent.click(screen.getByRole("button", { name: "Open folder in Vim" }));
  expect(state.launchTerminal).toHaveBeenCalledWith(
    expect.objectContaining({ location: { cwd: root, worktreePath: null } }),
  );
  await vi.waitFor(() =>
    expect(state.writeToTerminal).toHaveBeenCalledExactlyOnceWith("vim-test", "vim -- .\r"),
  );
});

it("explains why Vim cannot open a Windows folder with shell metacharacters", async () => {
  using _settings = setup();
  state.os = "windows";
  await using screen = await render(filePreview(null, null, "C:/work/one&two"));
  await userEvent.click(screen.getByRole("button", { name: "Choose editor" }));
  await vi.waitFor(() => {
    const reason = [...document.querySelectorAll('[role="menuitem"]')].find(
      (item) => item.textContent === "This path cannot be passed safely to Vim on Windows",
    );
    expect(reason?.getAttribute("aria-disabled")).toBe("true");
  });
  expect(state.launchTerminal).not.toHaveBeenCalled();
});

it("refuses Vim with a reason when the terminal shell has no known quoting rules", async () => {
  using _settings = setup();
  state.os = "linuxTcsh";
  await using screen = await render(filePreview(null));
  await expect.element(screen.getByRole("tree")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Open .*Vim/ })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Choose editor" }));
  await vi.waitFor(() => {
    const reason = [...document.querySelectorAll('[role="menuitem"]')].find(
      (item) =>
        item.textContent === "Vim needs a Bourne-compatible shell or fish as the terminal shell",
    );
    expect(reason?.getAttribute("aria-disabled")).toBe("true");
  });
  expect(state.launchTerminal).not.toHaveBeenCalled();
});

it("waits for the environment platform before offering a Vim command", async () => {
  using _settings = setup();
  state.os = null;
  await using screen = await render(filePreview(null));
  await expect.element(screen.getByRole("tree")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Open .*Vim/ })).not.toBeInTheDocument();
});

describe("source file focus", () => {
  it.each([false, true])("preserves a disk reload with mixed line endings=%s", async (mixed) => {
    using _settings = setup();
    await getSyntaxHighlighterPromise("typescript");
    const file = (contents: string) => {
      state.file = {
        relativePath: "server.ts",
        contents,
        byteLength: contents.length,
        truncated: false,
      };
      return filePreview("server.ts");
    };
    const editor = () =>
      document
        .querySelector("diffs-container")
        ?.shadowRoot?.querySelector<HTMLElement>("[data-content]");

    await using screen = await render(file("const server = 1;\n"));
    await vi.waitFor(() => expect(editor()?.textContent).toContain("server = 1"));
    await screen.rerender(
      file(mixed ? "const server = 2;\r\nconst port = 3;\n" : "const server = 2;\n"),
    );
    await vi.waitFor(() => expect(editor()?.textContent).toContain("server = 2"));
    expect(state.optimistic).toBeNull();

    editor()!.focus();
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}",
    );
    expect(state.optimistic).toBeNull();
    expect(editor()?.textContent).toContain("server = 2");
  });

  it("hands panel focus to the file's editor, which owns mod+f", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await getSyntaxHighlighterPromise("typescript");
    const panel = () => (
      <div {...workspaceAreaProps("panel", 1, "Workspace panel")}>
        <div data-right-panel-surface-content>{filePreview("server.ts")}</div>
      </div>
    );
    const editorHasFocus = () => expect(deepActiveElement()?.matches("[data-content]")).toBe(true);

    await using screen = await render(panel());
    const focus = createWorkspaceFocusController(document);
    using _focus = { [Symbol.dispose]: focus.dispose };
    expect(focus.focus("panel")).toBe(true);
    state.file = {
      relativePath: "server.ts",
      contents: "const server = 1;\n",
      byteLength: 18,
      truncated: false,
    };
    await screen.rerender(panel());
    await vi.waitFor(editorHasFocus);
    await userEvent.keyboard("x");
    await vi.waitFor(() => expect(deepActiveElement()?.textContent).toContain("xconst server"));

    (deepActiveElement() as HTMLElement).blur();
    expect(focus.focus("panel", false)).toBe(true);
    await vi.waitFor(editorHasFocus);
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}f{/Meta}" : "{Control>}f{/Control}",
    );
    await vi.waitFor(() => expect(deepActiveElement()).toBeInstanceOf(HTMLInputElement));
  });

  it.each([
    { canWrite: true, maximized: false },
    { canWrite: false, maximized: false },
    { canWrite: true, maximized: true },
    { canWrite: false, maximized: true },
    { canWrite: true, maximized: false, closeButton: true },
    { canWrite: false, maximized: false, closeButton: true },
    { canWrite: true, maximized: true, closeButton: true },
    { canWrite: true, maximized: false, formatted: true },
    { canWrite: false, maximized: true, formatted: true },
    { canWrite: true, maximized: true, closeButton: true, formatted: true },
  ])(
    "keeps focus in the file after Escape with write access=$canWrite and maximized=$maximized (close button=$closeButton, formatted=$formatted)",
    async ({ canWrite, maximized, closeButton, formatted }) => {
      using _settings = setup();
      localStorage.setItem("weave.renderMarkdown", String(formatted === true));
      state.canWrite = canWrite;
      await getSyntaxHighlighterPromise("markdown");
      const style = document.createElement("style");
      style.textContent = appCss;
      document.head.append(style);
      using _style = { [Symbol.dispose]: () => style.remove() };
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      await using resources = new AsyncDisposableStack();
      resources.defer(() => page.viewport(viewport.width, viewport.height));
      await page.viewport(1100, 800);
      const previous = useRightPanelStore.getState().byThreadKey;
      resources.defer(() => {
        useRightPanelStore.setState({ byThreadKey: previous });
      });
      const store = useRightPanelStore.getState();
      store.openFile(threadRef, "tasks.md");
      const layout = () =>
        selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, threadRef);
      const fileGroup = getTileGroups(layout()).find(({ tabs }) => tabs.includes("file:tasks.md"))!;
      if (maximized) store.applyTileAction(threadRef, { type: "maximize", groupId: fileGroup.id });
      const panel = selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        threadRef,
      );
      const file = markdownPreview(false, "# Find this heading\n");
      const noop = () => {};
      await using screen = await render(
        <div style={{ display: "flex", width: 1000, height: 600 }}>
          <ThreadTileWorkspace
            threadRef={threadRef}
            projectId={null}
            newThread={false}
            header={null}
            runningTerminalIds={[]}
            onCloseTileSurfaces={noop}
            conversation={
              <div {...workspaceAreaProps("composer", 2)}>
                <textarea aria-label="Chat composer" />
              </div>
            }
            panels={{
              surfaces: panel.surfaces,
              activeSurfaceId: panel.activeSurfaceId,
              environmentId: threadRef.environmentId,
              keybindings: [],
              getShortcutContext: () => ({
                terminalFocus: false,
                terminalOpen: false,
                previewFocus: false,
                previewOpen: false,
                isWeb: true,
                isDesktop: false,
              }),
              pendingSurfaceIds: new Set(),
              previewSessions: {},
              desktopByTabId: {},
              terminalLabelsById: new Map(),
              onActivate: (surface) => store.activateSurface(threadRef, surface.id),
              onCloseSurface: (surface) => store.closeSurface(threadRef, surface.id),
              onCloseOtherSurfaces: noop,
              onCloseSurfacesToRight: noop,
              onCloseAllSurfaces: noop,
              onCopyFilePath: noop,
              onAddBrowser: noop,
              onAddBrowserInProfile: noop,
              onAddTerminal: noop,
              onAddDiff: noop,
              onAddFiles: noop,
              onAddPullRequest: noop,
              onAddPullRequests: noop,
              onAddDevice: noop,
              browserAvailable: false,
              terminalAvailable: false,
              diffAvailable: false,
              filesAvailable: false,
              pullRequestAvailable: false,
              pullRequestsAvailable: false,
              deviceAvailable: false,
            }}
            renderSurface={() => file}
          />
        </div>,
      );
      const focus = createWorkspaceFocusController(document);
      using _focus = { [Symbol.dispose]: focus.dispose };
      const composer = screen.container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Chat composer"]',
      )!;
      const redirect = (event: KeyboardEvent) => {
        if (!shouldTypeToFocusComposer(event)) return;
        composer.focus();
        composer.value += event.key;
        event.preventDefault();
      };
      window.addEventListener("keydown", redirect);
      using _redirect = { [Symbol.dispose]: () => window.removeEventListener("keydown", redirect) };
      const tile = screen.container.querySelector('[data-tile-content="file:tasks.md"]')!;
      const fileView = tile.querySelector<HTMLElement>("[data-file-find-scope]")!;
      fileView.focus();
      expect(layout().focusedGroupId).toBe(fileGroup.id);
      await userEvent.keyboard(
        isMacPlatform(navigator.platform) ? "{Meta>}f{/Meta}" : "{Control>}f{/Control}",
      );
      const searchInput = formatted ? 'input[aria-label="Find in file"]' : "input[data-search]";
      await vi.waitFor(() => expect(deepActiveElement()?.matches(searchInput)).toBe(true));
      const search = deepActiveElement() as HTMLInputElement;
      await userEvent.keyboard("heading");
      expect(search.value).toBe("heading");
      if (closeButton) {
        const name = formatted ? "Close find" : canWrite ? "Close" : "Close file find";
        await userEvent.click(screen.getByRole("button", { name, exact: true }));
      } else {
        await userEvent.keyboard("{Escape}");
      }
      await vi.waitFor(() => expect(search.isConnected).toBe(false));
      await vi.waitFor(() => expect(tile.contains(document.activeElement)).toBe(true));
      const focusAfterClose = document.activeElement;
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "pasted text");
      const paste = new ClipboardEvent("paste", { bubbles: true, composed: true, clipboardData });
      const redirectPaste = vi.fn((event: ClipboardEvent) => pasteTextToFocusComposer(event));
      window.addEventListener("paste", redirectPaste, { once: true });
      deepActiveElement()!.dispatchEvent(paste);
      expect(redirectPaste).toHaveReturnedWith(null);
      await userEvent.keyboard("x");
      expect(composer.value).toBe("");
      expect(tile.contains(document.activeElement)).toBe(true);
      expect(layout().focusedGroupId).toBe(fileGroup.id);
      expect(layout().maximizedGroupId).toBe(maximized ? fileGroup.id : null);
      if (maximized) {
        await userEvent.keyboard("{Escape}");
        expect(layout().maximizedGroupId).toBeNull();
      }
      expect(focusAfterClose).toBe(fileView);
    },
  );

  it("keeps typing and paste out of the chat composer from a non-editable file view descendant", () => {
    const scope = document.createElement("div");
    scope.dataset.fileFindScope = "";
    scope.tabIndex = -1;
    const codeView = document.createElement("div");
    codeView.tabIndex = -1;
    scope.append(codeView);
    document.body.append(scope);
    using _scope = { [Symbol.dispose]: () => scope.remove() };
    codeView.focus();
    const typed = vi.fn((event: KeyboardEvent) => shouldTypeToFocusComposer(event));
    window.addEventListener("keydown", typed, { once: true });
    codeView.dispatchEvent(
      new KeyboardEvent("keydown", { key: "x", bubbles: true, composed: true }),
    );
    expect(typed).toHaveReturnedWith(false);
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "pasted text");
    const pasted = vi.fn((event: ClipboardEvent) => pasteTextToFocusComposer(event));
    window.addEventListener("paste", pasted, { once: true });
    codeView.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, composed: true, clipboardData }),
    );
    expect(pasted).toHaveReturnedWith(null);
  });

  it("opens find and replace from a rendered file without changing the saved preview preference", async () => {
    using _settings = setup();
    await getSyntaxHighlighterPromise("markdown");
    await using screen = await render(markdownPreview(false, "# Find this heading\n"));
    const find = screen.getByRole("button", { name: "Find in file", exact: true });
    await expect.element(find).toBeVisible();
    find.element().focus();
    const mod = isMacPlatform(navigator.platform)
      ? ["{Meta>}", "{/Meta}"]
      : ["{Control>}", "{/Control}"];
    await userEvent.keyboard(`${mod[0]}{Alt>}f{/Alt}${mod[1]}`);
    await vi.waitFor(() => expect(deepActiveElement()?.matches("input[data-search]")).toBe(true));
    const root = deepActiveElement()?.getRootNode();
    expect(root instanceof ShadowRoot && root.querySelector("input[data-replace]")).not.toBeNull();
    expect(localStorage.getItem("weave.renderMarkdown")).toBe("true");
  });

  it("opens source search for a read-only file", async () => {
    using _settings = setup();
    state.canWrite = false;
    await using screen = await render(markdownPreview(false, "# Find this heading\n"));
    await userEvent.click(screen.getByRole("button", { name: "Show markdown source" }));
    await userEvent.click(screen.getByRole("button", { name: "Find in file", exact: true }));
    await expect.element(screen.getByText("Find in source", { exact: true })).toBeVisible();
    await vi.waitFor(() => expect(deepActiveElement()?.matches("input[data-search]")).toBe(true));
    await userEvent.click(screen.getByRole("button", { name: "Close file find" }));
    await expect
      .element(screen.getByText("Find in source", { exact: true }))
      .not.toBeInTheDocument();
  });

  it("finds text in a formatted Markdown file, marks it and steps through it", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    const filler = Array.from({ length: 60 }, (_, line) => `Line ${line}.`).join("\n\n");
    await using screen = await render(
      <div style={{ width: 900, height: 400, display: "flex", flexDirection: "column" }}>
        {markdownPreview(
          false,
          `# The awning\n\nThe **aw**ning is \`awning\`.\n\nA striped   cloth.\n\n${filler}\n\n| Sign |\n| --- |\n| Awning |\n`,
        )}
      </div>,
    );
    const heading = screen.getByRole("heading", { name: "The awning" });
    await expect.element(heading).toBeVisible();
    const view = heading.element().closest<HTMLElement>("[data-file-find-scope]")!;
    view.focus();
    const mod = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    await userEvent.keyboard(`{${mod}>}f{/${mod}}`);
    const input = screen.getByRole("searchbox", { name: "Find in file" });
    await expect.element(input).toHaveFocus();
    await userEvent.keyboard("awning");
    await expect.element(screen.getByText("3 below", { exact: true })).toBeVisible();
    // The formatted view stays, and a match may span bold and plain text.
    await expect.element(heading).toBeVisible();
    const marked = (name: string) =>
      [...(CSS.highlights.get(name) ?? [])].map((range) => (range as Range).toString());
    await expect.poll(() => marked("weave-file-find-active")).toEqual(["awning"]);
    expect(marked("weave-file-find").toSorted()).toEqual(["Awning", "awning", "awning"]);

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expect.element(screen.getByText("3 above", { exact: true })).toBeVisible();
    await expect.poll(() => marked("weave-file-find-active")).toEqual(["Awning"]);
    await expect.element(screen.getByRole("cell", { name: "Awning" })).toBeInViewport();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("3 below", { exact: true })).toBeVisible();
    await expect.element(heading).toBeInViewport();

    // Stepping leaves every other mark alone.
    const added = vi.spyOn(CSS.highlights.get("weave-file-find")!, "add");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("2 below", { exact: true })).toBeVisible();
    await expect.poll(() => marked("weave-file-find-active")).toEqual(["awning"]);
    expect(marked("weave-file-find")).toHaveLength(3);
    expect(added).toHaveBeenCalledOnce();

    // The page shows a run of spaces as one.
    await userEvent.fill(input, "striped cloth");
    await expect.poll(() => marked("weave-file-find-active")).toEqual(["striped   cloth"]);

    await userEvent.keyboard("{Escape}");
    await expect.element(input).not.toBeInTheDocument();
    expect(document.activeElement).toBe(view);
    expect([...marked("weave-file-find"), ...marked("weave-file-find-active")]).toEqual([]);

    await userEvent.click(screen.getByRole("button", { name: "Show markdown source" }));
    await expect.element(heading).not.toBeInTheDocument();
  });

  it.each([
    { where: "the side panel", area: workspaceAreaProps("panel", 1, "Workspace panel") },
    // A tile belongs to no workspace area.
    { where: "a tile", area: { "data-tile-content": "" } },
  ])(
    "focuses the editor when a file row is clicked or activated with Enter in $where",
    async ({ area }) => {
      using _settings = setup();
      localStorage.setItem("weave.fileExplorerOpen", "true");
      const style = document.createElement("style");
      style.textContent = appCss;
      document.head.append(style);
      using _style = { [Symbol.dispose]: () => style.remove() };
      await getSyntaxHighlighterPromise("typescript");
      const read = (relativePath: string) => {
        state.file = {
          relativePath,
          contents: "const server = 1;\n",
          byteLength: 18,
          truncated: false,
        };
      };
      read("other.ts");
      // A file opens in a tab of its own, and the tab it was opened from stays hidden behind it.
      function Tabs() {
        const [paths, setPaths] = useState(["other.ts"]);
        const open = (path: string) => {
          read(path);
          setPaths((current) => (current.includes(path) ? current : [...current, path]));
        };
        return paths.map((path) => (
          <div key={path} hidden={path !== paths.at(-1)} data-right-panel-surface-content>
            {filePreview(path, null, undefined, open)}
          </div>
        ));
      }
      await using screen = await render(
        <>
          <div hidden>
            <div data-file-content-focus data-file-path="server.ts" tabIndex={-1} />
          </div>
          <div {...area} style={{ width: 900 }}>
            <Tabs />
          </div>
        </>,
      );
      using _focus = {
        [Symbol.dispose]: startWorkspaceFocus(),
      };
      const editorHasFocus = () =>
        expect(deepActiveElement()?.matches("[data-content]")).toBe(true);
      // The explorer measures its parent row; a wrapper without a box would cap it at the minimum.
      await expect
        .element(screen.getByRole("separator", { name: "Resize file explorer" }))
        .toHaveAttribute("aria-valuemax", "560");
      const folderRow = screen.getByRole("treeitem", { name: "src" });
      const fileRow = screen.getByRole("treeitem", { name: "server.ts" });

      (folderRow.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      expect(document.activeElement).toBe(folderRow.element());

      await userEvent.click(fileRow);
      await vi.waitFor(editorHasFocus);

      // The new tab has an explorer too, whose row belongs to the file already open.
      (fileRow.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(editorHasFocus);
    },
  );

  it.each([
    { path: "server.ts", contents: "const server = 1;\n" },
    { path: "notes.md", contents: "# Release notes\n" },
  ])(
    "gives the view of $path the keyboard when an answer's link opens it",
    async ({ path, contents }) => {
      using _settings = setup();
      const style = document.createElement("style");
      style.textContent = appCss;
      document.head.append(style);
      using _style = { [Symbol.dispose]: () => style.remove() };
      await getSyntaxHighlighterPromise("typescript");
      const previous = useRightPanelStore.getState().byThreadKey;
      using _panels = {
        [Symbol.dispose]: () => useRightPanelStore.setState({ byThreadKey: previous }),
      };
      state.file = { relativePath: path, contents, byteLength: contents.length, truncated: false };
      function OpenedFile() {
        const panel = useRightPanelStore((store) =>
          selectThreadRightPanelState(store.byThreadKey, threadRef),
        );
        const file = panel.surfaces.find((surface) => surface.kind === "file");
        return file ? (
          <div data-tile-content="" tabIndex={-1} style={{ width: 900 }}>
            {filePreview(file.relativePath)}
          </div>
        ) : null;
      }
      await using screen = await render(
        <>
          <div {...workspaceAreaProps("composer", 1)}>
            <textarea aria-label="Message" />
          </div>
          <ChatMarkdown text={`See [${path}](${path}).`} cwd="/workspace" threadRef={threadRef} />
          <OpenedFile />
        </>,
      );
      using _focus = { [Symbol.dispose]: startWorkspaceFocus() };
      const view = () => screen.container.querySelector("[data-file-find-scope]");
      const link = screen.getByRole("link", { name: path });
      await userEvent.click(screen.getByRole("textbox", { name: "Message" }));

      await userEvent.click(link);
      await vi.waitFor(() => expect(document.activeElement).toBe(view()));

      // Going on to type must not change the file, which saves by itself.
      await userEvent.keyboard("x");
      expect(state.optimistic).toBeNull();
      await userEvent.keyboard(
        isMacPlatform(navigator.platform) ? "{Meta>}f{/Meta}" : "{Control>}f{/Control}",
      );
      await vi.waitFor(() => {
        expect(deepActiveElement()).toBeInstanceOf(HTMLInputElement);
        expect(view()!.contains(document.activeElement)).toBe(true);
      });

      await userEvent.click(screen.getByRole("textbox", { name: "Message" }));
      await userEvent.click(link);
      await vi.waitFor(() => expect(document.activeElement).toBe(view()));
    },
  );

  it("keeps the focus in a file that turns out too long to edit", async () => {
    using _settings = setup();
    localStorage.setItem("weave.fileExplorerOpen", "true");
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    const tile = () => (
      <div data-tile-content="" tabIndex={-1} style={{ width: 900 }}>
        {filePreview("server.ts")}
      </div>
    );
    await using screen = await render(tile());
    using _focus = { [Symbol.dispose]: startWorkspaceFocus() };
    await userEvent.click(screen.getByRole("treeitem", { name: "server.ts" }));
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("File contents"),
    );
    state.file = {
      relativePath: "server.ts",
      contents: "const server = 1;\n",
      byteLength: 1_200_000,
      truncated: true,
    };
    await screen.rerender(tile());
    const view = screen.container.querySelector<HTMLElement>("[data-file-find-scope]")!;
    await vi.waitFor(() => expect(document.activeElement).toBe(view));

    await userEvent.click(screen.getByRole("treeitem", { name: "server.ts" }));
    await vi.waitFor(() => expect(document.activeElement).toBe(view));
  });
});

describe("source file scroll", () => {
  it("returns a file tab to where it was scrolled after another file was shown", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await getSyntaxHighlighterPromise("typescript");
    const sourceFile = (relativePath: string, lines: number) => {
      const contents = Array.from({ length: lines }, (_, i) => `const line${i} = ${i};`).join("\n");
      state.file = { relativePath, contents, byteLength: contents.length, truncated: false };
      // The app mounts under StrictMode, whose remount must not wipe the saved offset.
      return (
        <StrictMode>
          <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
            {filePreview(relativePath)}
          </div>
        </StrictMode>
      );
    };
    const scroller = () => document.querySelector<HTMLElement>(".file-preview-virtualizer");

    await using screen = await render(sourceFile("a.ts", 2000));
    await vi.waitFor(() => expect(scroller()?.scrollHeight).toBeGreaterThan(5000));
    scroller()!.scrollTop = 4200;
    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(4200));

    await screen.rerender(sourceFile("b.ts", 1500));
    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(0));
    await screen.rerender(sourceFile("a.ts", 2000));

    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(4200));
  });
});

describe("rendered Markdown task saves", () => {
  it("keeps a truncated read read-only without queuing a replacement", async () => {
    using _settings = setup();
    await using screen = await render(markdownPreview(true));
    using _timers = fakeTimers();
    const checkbox = screen.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox).not.toBeNull();
    expect(checkbox.disabled).toBe(true);
    expect(checkbox.readOnly).toBe(true);
    await act(async () => checkbox.click());
    await vi.advanceTimersByTimeAsync(500);
    expect(checkbox.checked).toBe(false);
    expect(state.optimistic).toBeNull();
    expect(state.writeFile).not.toHaveBeenCalled();
  });

  it("still toggles and saves tasks from a complete read", async () => {
    using _settings = setup();
    await using screen = await render(markdownPreview(false));
    using _timers = fakeTimers();
    const checkbox = screen.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox).not.toBeNull();
    expect(checkbox.disabled).toBe(false);
    await act(async () => checkbox.click());
    await vi.advanceTimersByTimeAsync(500);
    expect(state.writeFile).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        cwd: "/workspace",
        relativePath: "tasks.md",
        contents: "- [x] Keep the rest of this file\n",
      },
    });
  });
});

describe("workspace document previews", () => {
  it("keeps an unchanged document loaded when another workspace change lands", async () => {
    using _settings = setup();
    await using screen = await render(documentPreview("mutation-1", "revision-1"));
    const preview = screen.getByTestId("office-preview");
    await expect.element(preview).toHaveTextContent("/assets/report.docx?mint=1");
    const loaded = preview.element();

    await screen.rerender(documentPreview("mutation-2", "revision-1"));

    expect(state.mintUrl, "an unchanged document re-minted its URL").toHaveBeenCalledOnce();
    expect(screen.container.contains(loaded), "an unchanged document was remounted").toBe(true);
  });

  it("keeps an unchanged document mounted while its revision check reloads", async () => {
    using _settings = setup();
    await using screen = await render(documentPreview("mutation-1", "revision-1"));
    const preview = screen.getByTestId("office-preview");
    await expect.element(preview).toHaveTextContent("/assets/report.docx?mint=1");
    const loaded = preview.element();

    state.assetUrl = { _tag: "Loading" };
    await screen.rerender(filePreview("report.docx", "mutation-1"));
    await screen.rerender(documentPreview("mutation-1", "revision-1"));

    expect(
      state.mintUrl,
      "a reloading revision check re-minted the document URL",
    ).toHaveBeenCalledOnce();
    expect(
      screen.container.contains(loaded),
      "a reloading revision check remounted the document",
    ).toBe(true);
  });

  it("reloads the document when its URL can no longer be minted", async () => {
    using _settings = setup();
    await using screen = await render(documentPreview("mutation-1", "revision-1"));
    const preview = screen.getByTestId("office-preview");
    await expect.element(preview).toHaveTextContent("/assets/report.docx?mint=1");

    state.assetUrl = { _tag: "Failure" };
    await screen.rerender(filePreview("report.docx", "mutation-2"));

    await expect.element(preview).toHaveTextContent("/assets/report.docx?mint=2");
  });

  it("loads the new bytes when the document itself changes", async () => {
    using _settings = setup();
    await using screen = await render(documentPreview("mutation-1", "revision-1"));
    const preview = screen.getByTestId("office-preview");
    await expect.element(preview).toHaveTextContent("/assets/report.docx?mint=1");

    await screen.rerender(documentPreview("mutation-2", "revision-2"));

    await expect.element(preview).toHaveTextContent("/assets/report.docx?mint=2");
  });
});

describe("rendered Markdown select all", () => {
  it("selects only the rendered file, including after a task toggle", async () => {
    using _settings = setup();
    await using screen = await render(
      <>
        <p>Transcript text from the chat thread.</p>
        {markdownPreview(false, "- [ ] Task item\n\nRendered file body.\n")}
      </>,
    );
    const expectFileOnlySelection = async () => {
      await userEvent.keyboard(
        isMacPlatform(navigator.platform) ? "{Meta>}a{/Meta}" : "{Control>}a{/Control}",
      );
      const selection = window.getSelection()?.toString() ?? "";
      expect(selection).toContain("Rendered file body.");
      expect(selection).not.toContain("Transcript text from the chat thread.");
    };

    await userEvent.click(screen.getByText("Rendered file body."));
    await expectFileOnlySelection();
    // A toggled checkbox keeps focus on an input inside the preview.
    await userEvent.click(screen.getByRole("checkbox"));
    await expectFileOnlySelection();
  });
});

describe("missing linked files", () => {
  it("shows a missing image as missing and finds it through Go to file at the linked lines", async () => {
    using _settings = setup();
    state.readError = {
      failure: "operation_failed",
      operation: "read-file",
      message: "ENOENT: no such file",
    };
    using _palette = {
      [Symbol.dispose]: () => dispatchCommandPalette({ _tag: "SetOpen", open: false }),
    };
    await using screen = await render(
      <FilePreviewPanel
        environmentId={environmentId}
        cwd="/workspace"
        projectName="Project"
        relativePath="./shots/photo.png"
        threadRef={threadRef}
        composerDraftTarget={threadRef}
        keybindings={[]}
        availableEditors={[]}
        openInShortcutEnabled={false}
        revealLine={4}
        revealEndLine={8}
        revealRequestId={1}
        onOpenFile={vi.fn()}
        onNavigateFolder={vi.fn()}
        onOpenFilesTab={vi.fn()}
        folderTrail={undefined}
        onPendingChange={vi.fn()}
        selectedFilePending={false}
        workspaceMutationId={null}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Find photo.png" }));
    expect(useCommandPaletteStore.getState()).toMatchObject({
      open: true,
      mode: "files",
      openIntent: { kind: "files", query: "shots/photo.png", reveal: { line: 4, endLine: 8 } },
    });
  });

  it("offers Find by name for a missing image outside the workspace", async () => {
    using _settings = setup();
    state.readError = {
      failure: "operation_failed",
      operation: "read-file",
      message: "ENOENT: no such file",
    };
    using _palette = {
      [Symbol.dispose]: () => dispatchCommandPalette({ _tag: "SetOpen", open: false }),
    };
    await using screen = await render(filePreview("/elsewhere/shot.png"));
    await userEvent.click(screen.getByRole("button", { name: "Find shot.png" }));
    expect(useCommandPaletteStore.getState()).toMatchObject({
      mode: "files",
      openIntent: { kind: "files", query: "shot.png" },
    });
  });
});

// The sandboxed frame has an opaque origin, so the page reports its own load and scroll.
const SCROLL_PROBE_PAGE = `<!doctype html><body style="margin:0"><div style="height:6000px">Mock</div><script>
const loadId = Math.random().toString(36).slice(2);
addEventListener("message", (event) => {
  if (event.data?.scrollTo !== undefined) scrollTo(0, event.data.scrollTo);
  event.source.postMessage({ probe: true, loadId, scrollY: Math.round(scrollY) }, "*");
});
</script>`;

function htmlPageUrl(variant = "") {
  return `data:text/html,${encodeURIComponent(SCROLL_PROBE_PAGE + variant)}`;
}

function htmlPreview(
  workspaceMutationId: string,
  url: string,
  fileRevision: string,
  waiting = false,
  path = "/home/reader/mock.html",
) {
  state.assetUrl = {
    _tag: "Success",
    url,
    expiresAt: Number.MAX_SAFE_INTEGER,
    fileRevision,
    ...(waiting ? { waiting: true } : {}),
  };
  return filePreview(path, workspaceMutationId);
}

async function probeFrame(frame: HTMLIFrameElement, message: object = {}) {
  let reply: { loadId: string; scrollY: number } | undefined;
  const onMessage = (event: MessageEvent) => {
    if (event.source === frame.contentWindow && event.data?.probe === true) reply = event.data;
  };
  window.addEventListener("message", onMessage);
  try {
    return await vi.waitFor(() => {
      if (reply !== undefined) return reply;
      frame.contentWindow?.postMessage(message, "*");
      throw new Error("The HTML page has not answered");
    });
  } finally {
    window.removeEventListener("message", onMessage);
  }
}

describe("HTML file previews", () => {
  it.each([
    ["the drop-down", null, true],
    ["a new thread without a message", "draft-1", true],
    ["a thread", threadRef, false],
  ] as const)("opens a page of %s in the browser", async (_where, target, draft) => {
    using _settings = setup();
    state.openInBrowser.mockClear();
    const preview = htmlPreview("mutation-1", htmlPageUrl(), "revision-1", false, "out/mock.html");
    await using screen = await render(
      cloneElement(preview, { composerDraftTarget: target as never }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Open file in preview browser" }));
    expect(state.openInBrowser).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        filePath: "/workspace/out/mock.html",
        workspaceRoot: "/workspace",
        draft,
      }),
    );
  });

  it.each([
    ["outside the project", "/home/reader/mock.html"],
    ["inside the project", "reports/mock.html"],
  ])(
    "keeps an unchanged page %s loaded and scrolled while the thread changes the workspace",
    async (_where, path) => {
      using _settings = setup();
      const opened = htmlPageUrl();
      const preview = (mutation: string, url: string, waiting = false) =>
        htmlPreview(mutation, url, "revision-1", waiting, path);
      await using screen = await render(preview("mutation-1", opened));
      await vi.waitFor(() => expect(screen.container.querySelector("iframe")).not.toBeNull());
      const frame = screen.container.querySelector("iframe")!;
      const loaded = await probeFrame(frame, { scrollTo: 1500 });
      expect((await probeFrame(frame)).scrollY).toBe(1500);

      // An agent finishes a command elsewhere: the URL is re-minted for the same file revision.
      await screen.rerender(preview("mutation-2", opened, true));
      await screen.rerender(preview("mutation-2", htmlPageUrl(" ")));
      await screen.rerender(preview("mutation-3", htmlPageUrl("  ")));

      expect(screen.container.querySelector("iframe"), "the unchanged page was remounted").toBe(
        frame,
      );
      expect(frame.getAttribute("src")?.startsWith(opened)).toBe(true);
      expect(await probeFrame(frame), "the unchanged page reloaded").toEqual({
        ...loaded,
        scrollY: 1500,
      });
    },
  );

  it("loads the new page when the file itself changes", async () => {
    using _settings = setup();
    await using screen = await render(htmlPreview("mutation-1", htmlPageUrl(), "revision-1"));
    await vi.waitFor(() => expect(screen.container.querySelector("iframe")).not.toBeNull());

    const edited = htmlPageUrl("<p>Edited</p>");
    await screen.rerender(htmlPreview("mutation-2", edited, "revision-2"));

    await vi.waitFor(() =>
      expect(
        screen.container.querySelector("iframe")?.getAttribute("src")?.startsWith(edited),
      ).toBe(true),
    );
  });

  it("reloads an unchanged page on request, for edits to the assets beside it", async () => {
    using _settings = setup();
    await using screen = await render(
      htmlPreview("mutation-1", htmlPageUrl(), "revision-1", false, "reports/mock.html"),
    );
    await vi.waitFor(() => expect(screen.container.querySelector("iframe")).not.toBeNull());
    const loaded = await probeFrame(screen.container.querySelector("iframe")!);

    await userEvent.click(screen.getByRole("button", { name: "Reload page" }));

    await vi.waitFor(async () =>
      expect((await probeFrame(screen.container.querySelector("iframe")!)).loadId).not.toBe(
        loaded.loadId,
      ),
    );
  });
});

// The fragment keeps the preview's revision suffix out of the image data.
const ONE_PIXEL_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=#";

describe("image file previews", () => {
  function imagePreview(workspaceMutationId: string, url: string, fileRevision: string) {
    state.assetUrl = { _tag: "Success", url, expiresAt: Number.MAX_SAFE_INTEGER, fileRevision };
    return filePreview("chart.png", workspaceMutationId);
  }

  it("keeps an unchanged image's zoom while the thread changes the workspace", async () => {
    using _settings = setup();
    await using screen = await render(
      imagePreview("mutation-1", `${ONE_PIXEL_PNG}minted`, "revision-1"),
    );
    await expect.element(screen.getByText("1 × 1")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await expect.element(screen.getByText("125%")).toBeVisible();
    const image = screen.container.querySelector("img");

    await screen.rerender(imagePreview("mutation-2", `${ONE_PIXEL_PNG}renewed`, "revision-1"));

    await expect.element(screen.getByText("125%")).toBeVisible();
    expect(screen.container.querySelector("img"), "the unchanged image was remounted").toBe(image);
  });

  it("shows the new image when the file itself changes", async () => {
    using _settings = setup();
    await using screen = await render(
      imagePreview("mutation-1", `${ONE_PIXEL_PNG}minted`, "revision-1"),
    );
    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await expect.element(screen.getByText("125%")).toBeVisible();

    await screen.rerender(imagePreview("mutation-2", `${ONE_PIXEL_PNG}edited`, "revision-2"));

    await expect.element(screen.getByText("100%")).toBeVisible();
  });
});

describe("rendered Markdown previews", () => {
  it("keeps the rendered file and its scroll while the thread changes the workspace", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    const contents = Array.from({ length: 300 }, (_, i) => `Paragraph ${i}.`).join("\n\n");
    const preview = (mutation: string) => {
      // Each refetch returns a new object with the same contents.
      state.file = {
        relativePath: "notes.md",
        contents,
        byteLength: contents.length,
        truncated: false,
      };
      return (
        <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
          {filePreview("notes.md", mutation)}
        </div>
      );
    };
    const scroller = (from: Element) => {
      for (let node = from.parentElement; node; node = node.parentElement) {
        if (
          node.scrollHeight > node.clientHeight + 100 &&
          /auto|scroll/.test(getComputedStyle(node).overflowY)
        ) {
          return node;
        }
      }
      throw new Error("The rendered Markdown has no scroll container");
    };
    await using screen = await render(preview("mutation-1"));
    await expect.element(screen.getByText("Paragraph 299.")).toBeInTheDocument();
    const paragraph = screen.getByText("Paragraph 150.").element();
    const container = scroller(paragraph);
    container.scrollTop = 2000;
    await vi.waitFor(() => expect(container.scrollTop).toBe(2000));

    await screen.rerender(preview("mutation-2"));
    await screen.rerender(preview("mutation-3"));

    expect(screen.getByText("Paragraph 150.").element(), "the rendered file was remounted").toBe(
      paragraph,
    );
    expect(container.scrollTop).toBe(2000);
  });
});
