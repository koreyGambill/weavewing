import { BearerConnectionTarget, PrimaryConnectionTarget } from "@weave/client-runtime/connection";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  combineTerminalSessionState,
  EMPTY_TERMINAL_BUFFER_STATE,
  type KnownTerminalSession,
} from "@weave/client-runtime/state/terminal";
import {
  AuthOrchestrationOperateScope,
  DEFAULT_SERVER_SETTINGS,
  type DeviceServiceState,
  DROPDOWN_TERMINAL_THREAD_ID,
  EnvironmentId,
  isDropdownTerminalThreadId,
  type OutsideWorkspaceEditGrant,
  type ProjectReadFileInput,
  type ProjectReadFileResult,
  type ProjectWriteFileInput,
  ThreadId,
} from "@weave/contracts";
import { isMacPlatform } from "@weave/shared/keybindings";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { installFakeEnvironment } from "../../test/fakeEnvironment";
import { desktopLocalConnectionId } from "../connection/desktopLocal";
import { act, render } from "../../test/render";
import { useDropdownCloses } from "../dropdownCloses";
import { dropdownTerminalRef } from "../dropdownTerminal.logic";
import { useDropdownFilesStore } from "../dropdownFilesStore";
import { activeDropdownWorkspace, useDropdownTerminalStore } from "../dropdownTerminalStore";
import { CONVERSATION_TAB_ID, getTileGroups } from "../threadTileLayout";
import { appAtomRegistry, AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { projectEnvironment } from "../state/projects";
import { serverEnvironment } from "../state/server";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
} from "../rightPanelStore";
import { deviceEnvironment } from "../state/device";
import { environmentSession } from "../state/session";
import { environmentShell } from "../state/shell";
import type { EnvironmentPresentation } from "../state/environments";
import type { EnvironmentProject, EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { registerWorkspaceFocusCommands } from "./AppSidebarLayout";
import { shouldTypeToFocusComposer } from "./chat/composerFocusRedirect";
import { startWorkspaceFocus } from "../lib/workspaceFocus";
import { ConfirmDialogHost } from "./ConfirmDialogHost";
import { DropdownTerminalButton, DropdownTerminalHost } from "./DropdownTerminal";
// Files loads it on demand, which takes longer than one test may on a cold start.
import "./device/DevicePanel";
import "./files/FilePreviewPanel";
import {
  confirmProjectFileQueryData,
  setProjectFileQueryData,
} from "./files/projectFilesQueryState";
import { librarySearchOf, resetLibrarySearchForTests } from "./library/librarySearchStore";
import { useToolSidebarStore } from "../toolSidebarStore";
import "../index.css";

const fixture = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    environments: [] as EnvironmentPresentation[],
    primary: null as EnvironmentId | null,
    permitted: new Set<EnvironmentId>(),
    knownSessions: null as KnownTerminalSession[] | null,
    threads: [] as ReadonlyArray<{ id: string; title: string }>,
    projects: [] as ReadonlyArray<EnvironmentProject>,
    projectThreads: [] as ReadonlyArray<EnvironmentThreadShell>,
    sent: [] as unknown[],
    /** Every thread asked for since the file started, because an answer can be kept. */
    askedThreads: [] as string[],
    /** Answers a command in place of the empty success. */
    answer: null as ((input: unknown) => Promise<unknown> | undefined) | null,
    notesOffered: false,
    /** The only folder that a typed path finds. */
    folder: "/srv/data",
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    publish() {
      for (const listener of listeners) listener();
    },
  };
});

vi.mock("../state/environments", async (load) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await load<typeof import("../state/environments")>()),
    useEnvironments: () => ({
      environments: useSyncExternalStore(fixture.subscribe, () => fixture.environments),
    }),
    usePrimaryEnvironmentId: () => fixture.primary,
  };
});
// Classify as the desktop app does, so environments behind its local backends are on this computer.
vi.mock("../connection/desktopLocal", async (load) => {
  const actual = await load<typeof import("../connection/desktopLocal")>();
  return {
    ...actual,
    isEnvironmentOnThisComputer: (
      target: Parameters<typeof actual.isEnvironmentOnThisComputer>[0],
    ) => actual.isEnvironmentOnThisComputer(target, true),
  };
});
vi.mock("../state/session", async (load) => ({
  ...(await load<typeof import("../state/session")>()),
  useEnvironmentScope: (id: EnvironmentId) => fixture.permitted.has(id),
  readEnvironmentScope: (id: EnvironmentId) => fixture.permitted.has(id),
  useEnvironmentsWithScope: () => fixture.permitted,
}));
vi.mock("../state/filesystem", async (load) => ({
  ...(await load<typeof import("../state/filesystem")>()),
  useFilesystemReadAccess: (id: EnvironmentId) => ({
    canReadFiles: fixture.permitted.has(id),
    isPending: false,
    error: null,
  }),
}));
vi.mock("../state/entities", async (load) => ({
  ...(await load<typeof import("../state/entities")>()),
  useProjects: () => fixture.projects,
  useThreadShells: () => fixture.projectThreads,
  useVisibleThreadShells: () =>
    fixture.threads.map((thread) => ({
      ...thread,
      environmentId: fixture.primary,
      projectId: "project",
      archivedAt: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    })),
}));
vi.mock("../state/threads", async (load) => {
  const actual = await load<typeof import("../state/threads")>();
  const { quietThreadAtom } = actual.environmentThreadDetails;
  return {
    ...actual,
    environmentThreadDetails: {
      ...actual.environmentThreadDetails,
      quietThreadAtom: (ref: Parameters<typeof quietThreadAtom>[0]) => {
        fixture.askedThreads.push(ref.threadId);
        return quietThreadAtom(ref);
      },
    },
  };
});
vi.mock(import("../state/threadNotes"), async (load) => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const answer =
    <A,>(value: A) =>
    () =>
      Atom.make(AsyncResult.success(value));
  return {
    ...(await load()),
    environmentNotesOfferedAtom: Atom.family(() => Atom.make(() => fixture.notesOffered)) as never,
    threadNotesSettings: answer({ directory: "/notes" }) as never,
    threadNoteGet: answer({
      threadId: null,
      path: "/notes/Notes.md",
      text: "Buy milk",
      revision: "first",
      includeThreadId: false,
      resumeCommand: null,
      resumeExplanation: "",
    }) as never,
  };
});
vi.mock("../state/terminalSessions", async (load) => {
  const { Atom } = await import("effect/reactivity");
  const { applyTerminalAttachStreamEvent, EMPTY_TERMINAL_SESSION_STATE } =
    await import("@weave/client-runtime/state/terminal");
  const sessions = Atom.family((key: string) => {
    const [threadId, terminalId, cwd]: [ThreadId, string, string] = JSON.parse(key);
    return Atom.make({
      ...EMPTY_TERMINAL_SESSION_STATE,
      ...applyTerminalAttachStreamEvent(EMPTY_TERMINAL_SESSION_STATE, {
        type: "snapshot",
        snapshot: {
          threadId,
          terminalId,
          cwd,
          worktreePath: null,
          status: "running",
          pid: 123,
          history: `Saved output from ${cwd}\r\n`.repeat(46) + "$ ",
          exitCode: null,
          exitSignal: null,
          label: "Terminal",
          updatedAt: "2026-11-19T00:00:00.000Z",
        },
      }),
    });
  });
  return {
    ...(await load<typeof import("../state/terminalSessions")>()),
    useKnownTerminalSessions: (ref: { environmentId: EnvironmentId; threadId: ThreadId }) =>
      fixture.knownSessions?.filter(
        ({ target }) =>
          target.environmentId === ref.environmentId && target.threadId === ref.threadId,
      ) ?? null,
    attachedTerminalSessionAtom: (
      environmentId: EnvironmentId,
      input: { threadId: ThreadId; terminalId: string; cwd: string },
    ) => sessions(JSON.stringify([input.threadId, input.terminalId, input.cwd, environmentId])),
  };
});
vi.mock("../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => async (query: { input: { partialPath?: string } }) =>
    query.input.partialPath === `${fixture.folder}/`
      ? { _tag: "Success", value: { parentPath: fixture.folder, entries: [] } }
      : { _tag: "Failure" },
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: () => async (input: unknown) => {
    fixture.sent.push(input);
    return (await fixture.answer?.(input)) ?? { _tag: "Success", value: undefined };
  },
}));

function setup() {
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const noFolder = EnvironmentId.make("no-folder");
  const readOnly = EnvironmentId.make("read-only");
  fixture.knownSessions = null;
  fixture.sent = [];
  fixture.folder = "/srv/data";
  fixture.answer = null;
  fixture.threads = [];
  fixture.notesOffered = false;
  fixture.projects = [];
  fixture.projectThreads = [];
  useDropdownFilesStore.setState({ last: {}, shown: {} });
  fixture.primary = local;
  fixture.permitted = new Set([local, remote, noFolder]);
  fixture.environments = (
    [
      [local, "This PC", "/home/local"],
      [remote, "Build machine", "/home/remote"],
      [noFolder, "No-folder machine", undefined],
      [readOnly, "Read-only machine", "/home/read-only"],
    ] as const
  ).map(
    ([id, label, scratchWorkspaceRoot]) =>
      ({
        environmentId: id,
        label,
        entry: {
          target:
            id === local
              ? new PrimaryConnectionTarget({
                  environmentId: local,
                  label: "This PC",
                  httpBaseUrl: "http://localhost",
                  wsBaseUrl: "ws://localhost",
                })
              : new BearerConnectionTarget({
                  environmentId: id,
                  label,
                  connectionId: `pair:${id}`,
                }),
        },
        connection: { phase: "connected" },
        serverConfig: {
          homeDirectory: scratchWorkspaceRoot,
          scratchWorkspaceRoot: scratchWorkspaceRoot === undefined ? undefined : "/scratch",
          environment: { platform: { machine: id === local ? "laptop" : "server" } },
          settings: {
            scratchStartDirectory: "",
            ...(id === remote ? { environmentIcon: "cloud" } : {}),
          },
        },
      }) as EnvironmentPresentation,
  );
  useDropdownTerminalStore.setState({
    open: false,
    expanded: false,
    tabs: [{ id: DROPDOWN_TERMINAL_THREAD_ID, name: "local-lab", target: null }],
    activeTabId: DROPDOWN_TERMINAL_THREAD_ID,
  });
  useRightPanelStore.setState({ byThreadKey: {} });
  return { local, remote };
}

const project = (environmentId: EnvironmentId, id: string) =>
  ({
    environmentId,
    id,
    title: id,
    workspaceRoot: `/code/${id}`,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }) as unknown as EnvironmentProject;

const pressMod = (key: string) => {
  const mod = isMacPlatform(navigator.platform) ? "Meta" : "Control";
  return userEvent.keyboard(`{${mod}>}${key}{/${mod}}`);
};

function fixtureApp(controls?: React.ReactNode) {
  return (
    <AppAtomRegistryProvider>
      {controls}
      <ConfirmDialogHost />
      <DropdownTerminalHost />
    </AppAtomRegistryProvider>
  );
}

const sessionPicker = () => page.getByRole("button", { name: /^Terminal session:/ });
const openNewSessionMenu = () => sessionPicker().click();

const dropdownTerminal = () => page.getByRole("region", { name: "Drop-down terminal" });
const sessionDot = () =>
  page
    .getByRole("menuitemradio", { name: "This PC | local-lab" })
    .element()
    .querySelector<HTMLElement>("[data-session-theme-dot]")!.style.backgroundColor;
const dismissThemeMenu = () => userEvent.keyboard("{Escape}{Escape}");

async function openSessionStyle() {
  await sessionPicker().click();
  const session = page.getByRole("menuitemradio", { name: "This PC | local-lab" });
  await userEvent.hover(session);
  await userEvent.hover(
    page
      .elementLocator(session.element().parentElement!)
      .getByRole("menuitem", { name: "Style session" }),
  );
}

async function renderOpenTerminal() {
  await using stack = new AsyncDisposableStack();
  stack.use(await render(fixtureApp()));
  await pressMod("j");
  return stack.move();
}

async function applyOceanSessionTheme() {
  await openSessionStyle();
  await page.getByRole("menuitemradio", { name: "Ocean", exact: true }).click();
  await expect.element(dropdownTerminal()).toHaveAttribute("data-dropdown-session-theme", "ocean");
  await dismissThemeMenu();
}

async function addBuildToolsTab() {
  const terminal = dropdownTerminal();
  await terminal.getByRole("button", { name: "New session tab", exact: true }).click();
  await expect
    .element(terminal.getByRole("button", { name: "Tab 2", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.dblClick(terminal.getByRole("button", { name: "Tab 2", exact: true }));
  await terminal.getByRole("textbox", { name: "Tab name" }).fill("Build tools");
  await userEvent.keyboard("{Enter}");
  const buildTab = terminal.getByRole("button", { name: "Build tools", exact: true });
  await expect.element(buildTab).toHaveAttribute("aria-pressed", "true");
  return buildTab;
}

it("keeps each session’s machine across disconnects and reopening", async () => {
  using _environment = installFakeEnvironment([]);
  const { remote } = setup();
  using machineTheme = new DisposableStack();
  const key = "weave:machine-themes";
  const previous = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify({ [remote]: "dracula" }));
  machineTheme.defer(() => {
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  });
  await using _screen = await render(fixtureApp());
  const terminal = page.getByRole("region", { name: "Drop-down terminal" });
  const picker = sessionPicker();
  const input = terminal.getByRole("textbox", { name: "Terminal input" });
  const scrollback = terminal.getByRole("scrollbar", { name: "Terminal scrollback" });
  await pressMod("j");
  await expect.element(picker).toHaveAccessibleName("Terminal session: This PC | local-lab");
  expect(picker.element().querySelector("svg.lucide-laptop")).toBeTruthy();
  await expect
    .element(terminal.getByRole("img", { name: "Internal. Commands run on this machine." }))
    .toBeVisible();
  await expect.element(input).toHaveFocus();
  await expect.element(scrollback).toBeVisible();
  const initialEnvironments = fixture.environments;
  await act(() => {
    fixture.environments = initialEnvironments.filter(
      (environment) => environment.environmentId === remote,
    );
    fixture.publish();
  });
  await expect.element(picker).toHaveAccessibleName("Terminal session: This PC | local-lab");
  await expect.element(terminal.getByRole("status").getByText("Disconnected")).toBeVisible();
  await expect.element(input).not.toBeInTheDocument();
  await act(() => {
    fixture.environments = initialEnvironments;
    fixture.publish();
  });
  await expect.element(input).toHaveFocus();
  const tabs = terminal.getByRole("tab", { name: /^Terminal/ });
  await userEvent.keyboard("{Control>}a{/Control}t");
  await expect.poll(() => tabs.elements()).toHaveLength(2);

  await openNewSessionMenu();
  await expect
    .element(page.getByRole("menuitem", { name: /No-folder machine/ }))
    .toHaveAttribute("aria-disabled", "true");
  await expect
    .element(page.getByRole("menuitem", { name: /Read-only machine/ }))
    .toHaveAttribute("aria-disabled", "true");
  const remoteChoice = page.getByRole("menuitem", { name: "Build machine", exact: true });
  expect(remoteChoice.element().querySelector("svg.lucide-cloud")).toBeTruthy();
  await remoteChoice.click();
  const remoteName = useDropdownTerminalStore.getState().tabs[1]!.name;
  await expect
    .element(picker)
    .toHaveAccessibleName(`Terminal session: Build machine | ${remoteName}`);
  expect(picker.element().querySelector("svg.lucide-cloud")).toBeTruthy();
  await expect.element(terminal).toHaveAttribute("data-dropdown-session-theme", "dracula");
  const external = terminal.getByRole("img", {
    name: "External. Commands run on another machine.",
  });
  await expect.element(external).toBeVisible();
  await expect
    .element(terminal.getByText("Commands run on another machine."))
    .not.toBeInTheDocument();
  await expect.element(input).toHaveFocus();

  await expect.element(scrollback).toBeVisible();
  await pressMod("j");
  await expect.element(terminal).not.toBeInTheDocument();
  await pressMod("j");
  await expect
    .element(picker)
    .toHaveAccessibleName(`Terminal session: Build machine | ${remoteName}`);
  await expect.element(input).toHaveFocus();

  await act(() => {
    fixture.environments = fixture.environments.filter(
      (environment) => environment.environmentId !== remote,
    );
    fixture.publish();
  });
  await expect.element(terminal.getByRole("status").getByText("Disconnected")).toBeVisible();
  await expect
    .element(picker)
    .toHaveAccessibleName(`Terminal session: Build machine | ${remoteName}`);
  await expect.element(input).not.toBeInTheDocument();

  await picker.click();
  await page.getByRole("menuitemradio", { name: "This PC | local-lab" }).click();
  await expect.element(picker).toHaveAccessibleName("Terminal session: This PC | local-lab");
  await expect.element(input).toHaveFocus();
  await expect.poll(() => tabs.elements()).toHaveLength(2);
  await expect.element(scrollback).toBeVisible();
});

it("handles an outside click and keeps the toggle, shell and dialogs working", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  const outsideAction = vi.fn();
  await using _screen = await render(
    fixtureApp(
      <>
        <DropdownTerminalButton />
        <button
          className="fixed bottom-4 left-4"
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            outsideAction();
          }}
        >
          Underlying action
        </button>
      </>,
    ),
  );
  const outside = page.getByRole("button", { name: "Underlying action" });
  const toggle = page.getByRole("button", { name: "Drop-down terminal", exact: true });
  const terminal = page.getByRole("region", { name: "Drop-down terminal" });
  const input = terminal.getByRole("textbox", { name: "Terminal input" });

  await toggle.click();
  await expect.element(input).toHaveFocus();
  await vi.waitFor(() => expect(terminal.element().getBoundingClientRect().top).toBe(2));
  expect(terminal.element().querySelector("[data-tile-group]")).toHaveAttribute(
    "data-focused",
    "true",
  );
  expect(sessionPicker().element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    terminal.element().querySelector("header")!.getBoundingClientRect().bottom,
  );
  const canvas = page.elementLocator(terminal.element().querySelector("canvas")!);
  const sessions = page.getByRole("menu", { name: "Terminal sessions" });
  await sessionPicker().click();
  await expect.element(sessions).toBeVisible();
  const { width, height } = canvas.element().getBoundingClientRect();
  // The open menu covers the shell's top-left, so click where it is not.
  await canvas.click({ position: { x: width - 8, y: height - 8 } });
  await expect.element(sessions).not.toBeInTheDocument();
  await expect.element(terminal).toBeVisible();
  await canvas.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Select all", exact: true }).click();
  await expect.element(input).toHaveFocus();
  await userEvent.hover(terminal.getByRole("tab", { name: "Terminal 1", exact: true }));
  await terminal.getByRole("button", { name: "Close Terminal 1", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(terminal.getByRole("tab", { name: "Terminal 1" })).toBeVisible();

  const pin = terminal.getByRole("button", { name: "Pin drop-down terminal" });
  await pin.click();
  await expect.element(pin).toHaveAttribute("aria-pressed", "true");
  await sessionPicker().click();
  await expect.element(sessions).toBeVisible();
  await outside.click();
  await expect.element(sessions).not.toBeInTheDocument();
  await expect.element(outside).toHaveFocus();
  await expect.element(terminal).toBeVisible();
  await toggle.click();
  await expect.element(terminal).not.toBeInTheDocument();
  await toggle.click();
  await expect.element(pin).toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{Control>}a{/Control}{Shift>}P{/Shift}");
  await expect.element(pin).toHaveAttribute("aria-pressed", "false");

  await outside.click();
  await expect.element(terminal).not.toBeInTheDocument();
  expect(outsideAction).toHaveBeenCalledTimes(2);
  await expect.element(outside).toHaveFocus();

  await toggle.click();
  await expect.element(terminal.getByRole("tab", { name: "Terminal 1" })).toBeVisible();
  await expect.element(input).toHaveFocus();
  await toggle.click();
  await expect.element(terminal).not.toBeInTheDocument();
  await expect.element(toggle).toHaveFocus();
});

it("keeps sessions' shells apart and supports switching, renaming and filtered creation", async () => {
  using _environment = installFakeEnvironment([]);
  const { local, remote } = setup();
  await using _screen = await render(fixtureApp());
  const terminal = page.getByRole("region", { name: "Drop-down terminal" });
  const picker = sessionPicker();
  const input = terminal.getByRole("textbox", { name: "Terminal input" });
  const terminalsIn = (ref: ReturnType<typeof dropdownTerminalRef>) =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces.filter(
      (surface) => surface.kind === "terminal",
    );

  await pressMod("j");
  await expect.element(picker).toHaveAccessibleName("Terminal session: This PC | local-lab");
  await openNewSessionMenu();
  await page.getByRole("menuitem", { name: "Build machine", exact: true }).click();
  const generated = useDropdownTerminalStore.getState().tabs[1]!.name;
  expect(generated).toMatch(/^[a-z]+-[a-z]+$/);
  await expect
    .element(picker)
    .toHaveAccessibleName(`Terminal session: Build machine | ${generated}`);
  await expect.element(input).toHaveFocus();
  const [first, second] = useDropdownTerminalStore.getState().tabs;
  expect(terminalsIn(dropdownTerminalRef(local, first!.id))).toHaveLength(1);
  expect(terminalsIn(dropdownTerminalRef(remote, second!.id))).toHaveLength(1);

  await pressMod("1");
  await expect.element(picker).toHaveAccessibleName("Terminal session: This PC | local-lab");
  await expect.element(input).toHaveFocus();
  await pressMod("2");
  await expect
    .element(picker)
    .toHaveAccessibleName(`Terminal session: Build machine | ${generated}`);

  await picker.click();
  const remoteSession = page.getByRole("menuitemradio", { name: `Build machine | ${generated}` });
  await userEvent.hover(remoteSession);
  await page
    .elementLocator(remoteSession.element().parentElement!)
    .getByRole("menuitem", { name: "Rename session" })
    .click();
  await terminal.getByRole("textbox", { name: "Session name" }).fill("deploy");
  await userEvent.keyboard("{Enter}");
  await expect.element(picker).toHaveAccessibleName("Terminal session: Build machine | deploy");

  await picker.click();
  const filter = page.getByRole("textbox", { name: "Filter sessions" });
  await filter.fill("this pc");
  await page.getByRole("menuitemradio", { name: "This PC | local-lab" }).click();
  await expect.element(picker).toHaveAccessibleName("Terminal session: This PC | local-lab");
  await expect.element(input).toHaveFocus();

  await picker.click();
  await filter.fill("scratch");
  await expect.element(page.getByText("Create “scratch” on", { exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "This PC", exact: true }).click();
  await expect.element(picker).toHaveAccessibleName("Terminal session: This PC | scratch");
  await expect.element(input).toHaveFocus();
  await pressMod("n");
  await expect.element(picker).toHaveAccessibleName(/^Terminal session: This PC/);
  expect(useDropdownTerminalStore.getState().tabs).toHaveLength(4);
  expect(useDropdownTerminalStore.getState().tabs.some(({ name }) => name === "scratch")).toBe(
    true,
  );
});

it("applies preset and custom colors to the selected session and resets to the preset", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  await using _screen = await renderOpenTerminal();
  await openSessionStyle();
  const appAccent = sessionDot();
  await page.getByRole("menuitemradio", { name: "Grove", exact: true }).click();
  const groveAccent = sessionDot();
  expect(groveAccent).not.toBe(appAccent);
  const customColor = page.getByLabelText("Session color");
  await customColor.fill("#cc3344");
  await expect.element(customColor).toHaveValue("#cc3344");
  expect(sessionDot()).toBe("rgb(204, 51, 68)");
  await page.getByRole("button", { name: "Reset color" }).click();
  expect(sessionDot()).toBe(groveAccent);
  const ocean = page.getByRole("menuitemradio", { name: "Ocean", exact: true });
  await expect.element(ocean).toBeVisible();
  expect(ocean.element().querySelectorAll("span[aria-hidden] > span")).toHaveLength(3);
  await ocean.click();
  expect(sessionDot()).not.toBe(groveAccent);
  await expect.element(dropdownTerminal()).toHaveAttribute("data-dropdown-session-theme", "ocean");
});

it("starts a new session without the active session's theme and clears a theme to the computer default", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  await using _screen = await renderOpenTerminal();
  const terminal = dropdownTerminal();
  await applyOceanSessionTheme();
  await sessionPicker().click();
  await page.getByRole("menuitem", { name: "This PC", exact: true }).click();
  await expect.element(terminal).not.toHaveAttribute("data-dropdown-session-theme");
  await openSessionStyle();
  await page.getByRole("menuitemradio", { name: "Iris", exact: true }).click();
  await expect
    .element(sessionPicker())
    .toHaveAccessibleName("Terminal session: This PC | local-lab");
  await expect.element(terminal).toHaveAttribute("data-dropdown-session-theme", "iris");
  await page.getByRole("menuitemradio", { name: "Use computer default", exact: true }).click();
  await expect.element(terminal).not.toHaveAttribute("data-dropdown-session-theme");
});

it("shortens a renamed session tab's label as the tab strip narrows", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  await using _screen = await renderOpenTerminal();
  const buildTab = await addBuildToolsTab();
  const tabGroup = dropdownTerminal()
    .getByRole("group", { name: "Session tabs" })
    .element() as HTMLElement;
  tabGroup.style.maxWidth = "147px";
  await expect.poll(() => buildTab.element().textContent).toBe("Bui");
  tabGroup.style.maxWidth = "90px";
  await expect.poll(() => buildTab.element().textContent).toBe("2");
  tabGroup.style.removeProperty("max-width");
  await expect.poll(() => buildTab.element().textContent).toBe("Build tools");
});

it("styles a workspace tab without changing the session theme or the other tabs", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  await using _screen = await renderOpenTerminal();
  const terminal = dropdownTerminal();
  await applyOceanSessionTheme();
  const buildTab = await addBuildToolsTab();
  await buildTab.click({ button: "right" });
  await userEvent.hover(page.getByRole("menuitem", { name: "Style workspace tab", exact: true }));
  await page.getByRole("menuitemradio", { name: "Cyber", exact: true }).click();
  const workspace = () =>
    page.elementLocator(document.querySelector("[data-dropdown-workspace-palette]")!);
  await expect.element(workspace()).toHaveAttribute("data-dropdown-workspace-palette", "cyber");
  await expect.element(terminal).toHaveAttribute("data-dropdown-session-theme", "ocean");
  await dismissThemeMenu();
  await terminal.getByRole("button", { name: "Tab 1", exact: true }).click();
  await expect.element(workspace()).toHaveAttribute("data-dropdown-workspace-palette", "");
  await buildTab.click();
  await expect.element(workspace()).toHaveAttribute("data-dropdown-workspace-palette", "cyber");
});

it("styles a split tab without changing the session theme or the other split tab", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  await using _screen = await renderOpenTerminal();
  const terminal = dropdownTerminal();
  await applyOceanSessionTheme();
  const initialTab = terminal.getByRole("tab").first();
  const initialTabId = initialTab.element().getAttribute("data-tab-id")!;
  await terminal.getByRole("button", { name: "New tab", exact: true }).click();
  await expect.poll(() => terminal.getByRole("tab").elements()).toHaveLength(2);
  expect(useDropdownTerminalStore.getState().tabs).toHaveLength(1);
  const newTabId = terminal
    .getByRole("tab", { selected: true })
    .element()
    .getAttribute("data-tab-id")!;
  expect(newTabId).not.toBe(initialTabId);
  const tabPalette = (id: string) =>
    page.elementLocator(
      document.querySelector(
        `[data-tile-content="${CSS.escape(id)}"] [data-dropdown-tab-palette]`,
      )!,
    );
  const openTabStyle = async () => {
    await terminal.getByRole("toolbar", { name: /^Move tile:/ }).click({ button: "right" });
    await userEvent.hover(page.getByRole("menuitem", { name: "Style tab", exact: true }));
  };
  await openTabStyle();
  await page.getByRole("menuitemradio", { name: "Ember", exact: true }).click();
  await expect.element(tabPalette(newTabId)).toHaveAttribute("data-dropdown-tab-palette", "ember");
  await expect.element(terminal).toHaveAttribute("data-dropdown-session-theme", "ocean");
  await dismissThemeMenu();
  await initialTab.click();
  await expect.element(tabPalette(initialTabId)).toHaveAttribute("data-dropdown-tab-palette", "");
  await terminal.getByRole("tab").last().click();
  await expect.element(tabPalette(newTabId)).toHaveAttribute("data-dropdown-tab-palette", "ember");
  await openTabStyle();
  await page.getByRole("menuitemradio", { name: "Use workspace theme", exact: true }).click();
  await expect.element(tabPalette(newTabId)).toHaveAttribute("data-dropdown-tab-palette", "");
});

it("asks before closing a session tab and keeps it when canceled", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  await using _screen = await renderOpenTerminal();
  const terminal = dropdownTerminal();
  const buildTab = await addBuildToolsTab();
  const closeBuild = terminal.getByRole("button", { name: "Close tab Build tools", exact: true });
  await userEvent.hover(buildTab);
  await closeBuild.click();
  const closePrompt = page.getByRole("dialog", { name: "Confirm close tab Build tools" });
  await expect.element(closePrompt.getByText("Are you sure?")).toBeVisible();
  await closePrompt.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(buildTab).toBeVisible();
  await userEvent.hover(buildTab);
  await closeBuild.click();
  await closePrompt.getByRole("button", { name: "Close tab", exact: true }).click();
  await expect.element(buildTab).not.toBeInTheDocument();
  await expect
    .element(terminal.getByRole("button", { name: "Tab 1", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
});

it("closes a tab's browser and files with the tab", async () => {
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  await using _screen = await renderOpenTerminal();
  const terminal = dropdownTerminal();
  const buildTab = await addBuildToolsTab();
  const [session] = useDropdownTerminalStore.getState().tabs;
  const ref = dropdownTerminalRef(local, activeDropdownWorkspace(session!).id);
  useDropdownCloses.setState({ pages: [], devices: [] });
  // Behind another tab, so neither tile has to draw here.
  await terminal.getByRole("button", { name: "Tab 1", exact: true }).click();
  await act(() => {
    useRightPanelStore.getState().openBrowser(ref, "page-1");
    useRightPanelStore.getState().openFile(ref, "notes.md");
  });
  await userEvent.hover(buildTab);
  await terminal.getByRole("button", { name: "Close tab Build tools", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Confirm close tab Build tools" })
    .getByRole("button", { name: "Close tab", exact: true })
    .click();
  await expect.element(buildTab).not.toBeInTheDocument();
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces,
  ).toEqual([]);
  // This computer is not connected, so its server closes the page later.
  expect(useDropdownCloses.getState().pages).toEqual([
    { ...ref, tabId: "page-1", serverEpoch: null },
  ]);
  useDropdownCloses.setState({ pages: [], devices: [] });
});

it("asks before closing a session and keeps it when canceled", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  await using _screen = await render(fixtureApp());
  await pressMod("j");
  const closeSession = async () => {
    await sessionPicker().click();
    const row = page.getByRole("menuitemradio", { name: "This PC | local-lab" });
    await userEvent.hover(row);
    await page
      .elementLocator(row.element().parentElement!)
      .getByRole("menuitem", { name: "Close session", exact: true })
      .click();
  };
  await closeSession();
  const prompt = page.getByRole("menu", { name: "Confirm close session" });
  await expect.element(prompt.getByText("Are you sure?")).toBeVisible();
  await prompt.getByRole("menuitem", { name: "Cancel", exact: true }).click();
  await expect.element(prompt).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("menuitemradio", { name: "This PC | local-lab" }))
    .toBeVisible();
  await page.getByRole("menuitem", { name: "Close session", exact: true }).click();
  await prompt.getByRole("menuitem", { name: "Close session", exact: true }).click();
  await expect.element(page.getByRole("heading", { name: "Choose computer" })).toBeVisible();
});

it("keeps the drop-down open after closing the last terminal", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  await using _screen = await render(fixtureApp());
  await pressMod("j");
  const terminal = page.getByRole("region", { name: "Drop-down terminal" });
  await userEvent.hover(terminal.getByRole("tab", { name: "Terminal 1", exact: true }));
  await terminal.getByRole("button", { name: "Close Terminal 1", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.element(terminal.getByRole("heading", { name: "Choose computer" })).toBeVisible();
  expect(useDropdownTerminalStore.getState().tabs).toHaveLength(0);
  await expect.element(terminal).toHaveFocus();
  await terminal.getByRole("button", { name: "Build machine", exact: true }).click();
  await expect.element(sessionPicker()).toHaveAccessibleName(/^Terminal session: Build machine/);
  await expect.element(terminal.getByRole("textbox", { name: "Terminal input" })).toHaveFocus();
});

it("lists every environment to start a session on and opens new ones where the active session runs", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  await using screen = await render(fixtureApp());
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
  await pressMod("j");
  const picker = sessionPicker();
  await picker.click();
  await expect.element(page.getByText("New session on", { exact: true })).toBeVisible();
  const rows = page
    .getByRole("group", { name: "New session on" })
    .getByRole("menuitem")
    .elements()
    .map((row) => row.textContent);
  expect(rows[0]).toMatch(/^This PC/);
  expect(rows.slice(1)).toEqual(["Build machine", "No-folder machine", "Read-only machine"]);
  await userEvent.keyboard("{Escape}");
  expect(useDropdownTerminalStore.getState().tabs).toHaveLength(1);

  await picker.click();
  await page.getByRole("menuitem", { name: "Build machine", exact: true }).click();
  await expect.element(picker).toHaveAccessibleName(/^Terminal session: Build machine/);
  await pressMod("n");
  await expect.poll(() => useDropdownTerminalStore.getState().tabs).toHaveLength(3);
  expect(useDropdownTerminalStore.getState().tabs.at(-1)!.target?.environmentId).toBe("remote");

  await picker.click();
  await page.getByRole("menuitem", { name: "Add connection", exact: true }).click();
  expect(navigate).toHaveBeenCalledWith({ to: "/settings/connections", hash: "connect-wizard" });
  expect(useDropdownTerminalStore.getState().tabs).toHaveLength(3);
});

it("starts sessions on each of two environments on this computer", async () => {
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  const wsl = EnvironmentId.make("wsl");
  const pc = fixture.environments[0]!;
  fixture.permitted.add(wsl);
  fixture.environments = [
    pc,
    {
      ...pc,
      environmentId: wsl,
      label: "WSL",
      entry: {
        target: new BearerConnectionTarget({
          environmentId: wsl,
          label: "WSL",
          connectionId: desktopLocalConnectionId("wsl:Ubuntu"),
        }),
      },
    } as EnvironmentPresentation,
    ...fixture.environments.slice(1),
  ];
  await using _screen = await render(fixtureApp());
  await pressMod("j");
  const picker = sessionPicker();
  const tabs = () => useDropdownTerminalStore.getState().tabs;

  await picker.click();
  await page.getByRole("menuitem", { name: "WSL", exact: true }).click();
  await expect.element(picker).toHaveAccessibleName(/^Terminal session: WSL/);
  expect(tabs().at(-1)!.target?.environmentId).toBe(wsl);

  await picker.click();
  await page.getByRole("menuitem", { name: "This PC", exact: true }).click();
  await expect.element(picker).toHaveAccessibleName(/^Terminal session: This PC/);
  expect(tabs().at(-1)!.target?.environmentId).toBe(local);

  await pressMod("2");
  await expect.element(picker).toHaveAccessibleName(/^Terminal session: WSL/);
  await picker.click();
  const filter = page.getByRole("textbox", { name: "Filter sessions" });
  // Enter picks the first match while one exists, so no row may promise that Enter creates.
  await filter.fill("WSL");
  await expect.element(page.getByText("Create “WSL” on", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Enter", { exact: true })).not.toBeInTheDocument();
  await filter.fill("deploy");
  await expect.element(page.getByText("Create “deploy” on", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Enter", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(picker).toHaveAccessibleName("Terminal session: WSL | deploy");
  expect(tabs().find(({ name }) => name === "deploy")!.target?.environmentId).toBe(wsl);
});

it("shows a single new-session row when one environment is connected", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  fixture.environments = fixture.environments.slice(0, 1);
  await using _screen = await render(fixtureApp());
  await pressMod("j");
  await sessionPicker().click();
  await expect.element(page.getByText("New session on", { exact: true })).not.toBeInTheDocument();
  await page.getByRole("menuitem", { name: "New session", exact: true }).click();
  await expect.poll(() => useDropdownTerminalStore.getState().tabs).toHaveLength(2);
});

it("starts new tabs in the machine home and inherits the source directory for splits", async () => {
  using _environment = installFakeEnvironment([]);
  const { local, remote } = setup();
  const ref = dropdownTerminalRef(local);
  const store = useRightPanelStore.getState();
  store.openTerminal(ref, "project", { cwd: "/project/at-launch", worktreePath: null });
  store.openTerminal(ref, "moved", { cwd: "/other/moved-worktree", worktreePath: null });
  store.applyTileAction(ref, { type: "close-tab", tabId: CONVERSATION_TAB_ID });
  fixture.knownSessions = [
    {
      target: { ...ref, terminalId: "project" },
      state: combineTerminalSessionState(
        {
          threadId: ref.threadId,
          terminalId: "project",
          label: "Project",
          cwd: "/project/on-server",
          worktreePath: null,
          status: "running",
          pid: 123,
          hasRunningSubprocess: false,
          exitCode: null,
          exitSignal: null,
          updatedAt: "2026-11-19T00:00:00.000Z",
        },
        EMPTY_TERMINAL_BUFFER_STATE,
      ),
    },
  ];
  const terminalPaths = (environmentId: EnvironmentId, tabId?: string) =>
    selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      dropdownTerminalRef(environmentId, tabId),
    ).surfaces.flatMap((surface) =>
      surface.kind === "terminal" ? [surface.launchContext?.cwd] : [],
    );

  await using _screen = await render(fixtureApp());
  const terminal = page.getByRole("region", { name: "Drop-down terminal" });
  await pressMod("j");
  await terminal.getByRole("tab", { name: "Project", exact: true }).click();
  await terminal.getByRole("button", { name: "New tab", exact: true }).click();
  expect(terminalPaths(local)).toEqual([
    "/project/at-launch",
    "/other/moved-worktree",
    "/home/local",
  ]);

  await terminal.getByRole("tab", { name: "Project", exact: true }).click();
  await terminal.getByRole("toolbar", { name: /^Move tile:/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^New tile below/ }).click();
  await expect
    .poll(() => terminalPaths(local))
    .toEqual(["/project/at-launch", "/other/moved-worktree", "/home/local", "/project/on-server"]);
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces.at(-1),
  ).toMatchObject({ launchContext: { inheritCwdFromTerminalId: "project" } });

  await openNewSessionMenu();
  await page.getByRole("menuitem", { name: "Build machine", exact: true }).click();
  const remoteTab = useDropdownTerminalStore.getState().tabs[1]!;
  await expect.poll(() => terminalPaths(remote, remoteTab.id)).toEqual(["/home/remote"]);
});

it("moves keyboard focus between split terminals with Leader+h", async () => {
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  const ref = dropdownTerminalRef(local);
  const store = useRightPanelStore.getState();
  store.openTerminal(ref, "left", { cwd: "/left", worktreePath: null });
  store.openTerminal(ref, "right", { cwd: "/right", worktreePath: null });
  const layout = () => selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, ref);
  const leftGroup = getTileGroups(layout()).find((group) => group.tabs.includes("terminal:left"))!;
  store.applyTileAction(ref, {
    type: "split",
    tabId: "terminal:right",
    targetGroupId: leftGroup.id,
    axis: "horizontal",
    side: "after",
    groupId: "right-group",
    splitId: "terminal-split",
  });
  expect(getTileGroups(layout()).some((group) => group.id === "right-group")).toBe(true);
  store.applyTileAction(ref, { type: "close-tab", tabId: CONVERSATION_TAB_ID });

  await using _screen = await render(fixtureApp());
  const terminal = page.getByRole("region", { name: "Drop-down terminal" });
  await pressMod("j");
  const focusedTile = () =>
    document.activeElement instanceof HTMLTextAreaElement
      ? document.activeElement.closest("[data-tile-content]")?.getAttribute("data-tile-content")
      : null;
  await expect.element(terminal.getByRole("tab", { name: "right", exact: true })).toBeVisible();
  await vi.waitFor(() => expect(focusedTile()).toBe("terminal:right"));
  expect(layout().focusedGroupId).toBe("right-group");

  await userEvent.keyboard("{Control>}a{/Control}h");
  expect(layout().focusedGroupId).toBe(leftGroup.id);
  await vi.waitFor(() => expect(focusedTile()).toBe("terminal:left"));
});

const areaTile = (tab: string) =>
  dropdownTerminal().element().querySelector<HTMLElement>(`[data-tile-content^="${tab}"]`);
/** Without the part that is new for every terminal. */
const named = (tab: string) => tab.replace(/(term-\d+)-[-0-9a-f]{36}/, "$1");
/** Where the keyboard is: a tab, a chooser, or the element itself. */
const keyboardIn = () => {
  const active = document.activeElement;
  return named(
    active?.closest("[data-tile-content]")?.getAttribute("data-tile-content") ??
      (active?.closest("[data-tile-chooser]") ? "chooser" : (active?.tagName ?? "nowhere")),
  );
};
const tabsIn = (ref: ReturnType<typeof dropdownTerminalRef>) =>
  getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, ref)).map(
    (group) => group.tabs.map(named).join(" "),
  );
/** The area that has the keyboard, which waits on the tile's frame until the area is there. */
const areaWithKeyboard = (ref: ReturnType<typeof dropdownTerminalRef>, name?: string) =>
  vi.waitFor(() => {
    const tab = keyboardIn();
    const areas = tabsIn(ref).flatMap((tabs) => tabs.split(" "));
    expect(
      areas.filter((area) => !area.startsWith("terminal")),
      name,
    ).toContain(tab);
    return tab;
  });
const closeFirstTerminal = (ref: ReturnType<typeof dropdownTerminalRef>) =>
  act(() => {
    const store = useRightPanelStore.getState();
    const [terminal] = selectThreadRightPanelState(store.byThreadKey, ref).surfaces;
    if (terminal?.kind === "terminal") store.closeTerminal(ref, terminal.id, terminal.resourceId);
  });
/** The leader's two keys must come within 200 ms, which a busy computer can miss. */
const pressLeader = () =>
  vi.waitFor(async () => {
    await userEvent.keyboard("{Control>}a{/Control}");
    expect(document.querySelector("[data-leader-key-sign]")).not.toBeNull();
  });
const chooseArea = async (letter = "") => {
  await pressLeader();
  await userEvent.keyboard(`a${letter}`);
};

it("opens a terminal at once for a split, and an area with Leader+A and one more letter", async () => {
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  const ref = dropdownTerminalRef(local);
  await using _terminal = await renderOpenTerminal();
  const input = dropdownTerminal().getByRole("textbox", { name: "Terminal input" });
  await expect.element(input).toHaveFocus();
  const shellGot: string[] = [];
  input.element().addEventListener("keydown", (event) => {
    if (!(event as KeyboardEvent).ctrlKey) shellGot.push((event as KeyboardEvent).key);
  });

  await chooseArea("c");
  await vi.waitFor(() => expect(keyboardIn()).toBe("view:calendar"));
  // The letters after the leader pick; none of them reaches the shell.
  expect(shellGot.filter((key) => key === "c")).toEqual([]);
  expect(tabsIn(ref)).toEqual(["terminal:term-1", "view:calendar"]);

  await userEvent.keyboard("{Control>}a{/Control}%");
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-2"));
  expect(tabsIn(ref)).toEqual(["terminal:term-1", "view:calendar", "terminal:term-2"]);

  // It is open already, so the chooser leads there instead of opening it twice.
  await chooseArea();
  expect(keyboardIn()).toBe("chooser");
  const again = dropdownTerminal().getByRole("button", { name: "Calendar", exact: true });
  await expect.element(again).toHaveAttribute("aria-disabled", "true");
  await expect.element(again).toHaveAccessibleDescription("Calendar is open in tile 2");
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-2"));
  expect(tabsIn(ref)).toHaveLength(3);
  await expect.element(dropdownTerminal()).toBeVisible();
});

it("opens the chooser as a tab where the tile is too narrow to split, and holds no letter back", async () => {
  const { innerWidth, innerHeight } = window;
  await using stack = new AsyncDisposableStack();
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1100, 800);
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  const ref = dropdownTerminalRef(local);
  stack.use(await renderOpenTerminal());
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await pressLeader();
  await userEvent.keyboard("%");
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-2"));
  await act(() => {
    const store = useRightPanelStore.getState();
    const { root } = selectThreadTileLayout(store.byThreadKey, ref);
    if (root.kind === "split")
      store.applyTileAction(ref, { type: "resize", splitId: root.id, ratio: 0.99 });
  });
  await vi.waitFor(() =>
    expect(areaTile("terminal:term-2")!.getBoundingClientRect().width).toBeLessThan(40),
  );
  await chooseArea();
  expect(keyboardIn()).toBe("chooser");
  await userEvent.keyboard("c");
  await vi.waitFor(() => expect(keyboardIn()).toBe("view:calendar"));
  expect(tabsIn(ref)).toEqual(["terminal:term-1", "terminal:term-2 view:calendar"]);
});

it("asks the server for no thread under the id of a drop-down tab", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  expect(fixture.askedThreads.filter(isDropdownTerminalThreadId)).toEqual([]);
});

it("opens the computer's notes with one letter, ready to type", async () => {
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  fixture.notesOffered = true;
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await chooseArea("n");
  const notes = dropdownTerminal().getByRole("textbox", { name: "Notes" });
  await expect.element(notes).toHaveValue("Buy milk");
  await expect.element(notes).toHaveFocus();
  expect(tabsIn(dropdownTerminalRef(local)).join(" ")).toContain("view:notes");

  // The terminal needs its computer; the page stays readable without it, cursor included.
  (notes.element() as HTMLTextAreaElement).setSelectionRange(3, 3);
  await act(() => {
    fixture.environments = fixture.environments.filter(
      ({ environmentId }) => environmentId !== local,
    );
    fixture.publish();
  });
  await expect.element(dropdownTerminal().getByText("Disconnected")).toBeVisible();
  await expect.element(notes).toHaveValue("Buy milk");
  expect((notes.element() as HTMLTextAreaElement).selectionStart).toBe(3);
  expect(notes.element().closest('[data-dropdown-area="notes"]')).not.toBeNull();
});

it("picks no area with a key that is still held down", async () => {
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await pressLeader();
  await userEvent.keyboard("{a>4}{/a}");
  expect(keyboardIn()).toBe("chooser");
  expect(tabsIn(dropdownTerminalRef(local)).join(" ")).not.toContain("view:automations");
  await userEvent.keyboard("a");
  await vi.waitFor(() => expect(keyboardIn()).toBe("view:automations"));
});

it("gives the focus back to the area or chooser in use, after the session list and reopening", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await chooseArea("c");
  await vi.waitFor(() => expect(keyboardIn()).toBe("view:calendar"));
  await act(() => {
    const store = useDropdownTerminalStore.getState();
    const [first] = store.tabs;
    store.addTab(first!.target!);
    store.renameTab(first!.id, "areas");
  });
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await sessionPicker().click();
  await page.getByRole("menuitemradio", { name: "This PC | areas" }).click();
  await vi.waitFor(() => expect(keyboardIn()).toBe("view:calendar"));

  await chooseArea();
  expect(keyboardIn()).toBe("chooser");
  await pressMod("j");
  await expect.element(dropdownTerminal()).not.toBeInTheDocument();
  await pressMod("j");
  await vi.waitFor(() => expect(keyboardIn()).toBe("chooser"));
});

it("shows Files in a folder of the session's computer, and starts the next one there", async () => {
  using _environment = installFakeEnvironment([]);
  const { local, remote } = setup();
  const ref = dropdownTerminalRef(local);
  fixture.projects = [project(local, "older"), project(local, "newer"), project(remote, "away")];
  fixture.projectThreads = [
    {
      environmentId: local,
      projectId: "newer",
      archivedAt: null,
      createdAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-01T00:00:00.000Z",
    } as unknown as EnvironmentThreadShell,
  ];
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await chooseArea("e");
  const folders = dropdownTerminal().getByRole("option");
  await vi.waitFor(() =>
    expect(folders.elements().map((option) => option.getAttribute("title"))).toEqual([
      "/home/local",
      "/code/newer",
      "/code/older",
    ]),
  );
  await folders.nth(1).click();
  const folder = dropdownTerminal().getByRole("button", { name: /^Folder: newer/ });
  await expect.element(folder).toBeVisible();
  await vi.waitFor(() => expect(keyboardIn()).toBe("files"));

  // Choosing Files again leads to the open one.
  await chooseArea("e");
  expect(tabsIn(ref).filter((tab) => tab === "files")).toHaveLength(1);

  await act(() => useRightPanelStore.getState().closeSurface(ref, "files"));
  await act(() => useDropdownFilesStore.setState({ shown: {} }));
  await page.elementLocator(areaTile("terminal:term-1")!).click({ position: { x: 40, y: 40 } });
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await chooseArea("e");
  await expect.element(folder).toBeVisible();

  // An opened file takes the tree's tile and leaves the terminal in view.
  const tiles = () =>
    getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, ref)).map(
      (group) => group.tabs,
    );
  const before = tiles();
  await act(() => useRightPanelStore.getState().openFile(ref, "README.md"));
  expect(tiles()).toEqual(
    before.map((tabs) => tabs.map((tab) => (tab === "files" ? "file:README.md" : tab))),
  );

  await folder.click();
  const path = page.getByRole("dialog", { name: "Choose a folder" }).getByRole("combobox");
  await path.fill("~/nowhere");
  await page.getByRole("option", { name: "Open ~/nowhere" }).click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("This folder does not exist or cannot be read.");
  // A file whose edit is not saved yet keeps its folder open.
  await act(() => setProjectFileQueryData(local, "/code/newer", "README.md", "edited"));
  await path.fill(fixture.folder);
  const openFolder = page.getByRole("option", { name: `Open ${fixture.folder}` });
  await openFolder.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("README.md is not saved yet, so this folder stays open.");
  expect(tiles().flat()).toContain("file:README.md");
  await act(() => confirmProjectFileQueryData(local, "/code/newer", "README.md", "edited"));
  await openFolder.click();
  await expect
    .element(dropdownTerminal().getByRole("button", { name: /^Folder: data/ }))
    .toBeVisible();

  // Windows computers name folders by drive or by server.
  for (const [windowsFolder, name] of [
    ["C:\\Work", "Work"],
    ["\\\\server\\share", "share"],
  ] as const) {
    fixture.folder = windowsFolder;
    await dropdownTerminal()
      .getByRole("button", { name: /^Folder: / })
      .click();
    await path.fill(windowsFolder);
    await page.getByRole("option", { name: `Open ${windowsFolder}` }).click();
    await expect
      .element(dropdownTerminal().getByRole("button", { name: new RegExp(`^Folder: ${name}`) }))
      .toBeVisible();
  }
});

/** Files on a computer whose server knows only `/code/shop`, with the server's rules for saving. */
function installHostFiles(files: Map<string, string>) {
  using stack = new DisposableStack();
  const root = "/code/shop";
  let grants: ReadonlyArray<OutsideWorkspaceEditGrant> = [];
  const config = () => ({
    environment: { platform: { os: "linux" }, capabilities: {} },
    settings: { ...DEFAULT_SERVER_SETTINGS, outsideWorkspaceEditGrants: grants },
  });
  const configAtom = Atom.make(config()).pipe(Atom.keepAlive);
  const canGrantAtom = Atom.make(true).pipe(Atom.keepAlive);
  const grantFor = (path: string) =>
    grants.find((grant) => grant.kind === "file" && grant.path === path);
  const setGrants = (next: typeof grants) => {
    grants = next;
    appAtomRegistry.set(configAtom, config());
  };
  const read = ({ cwd, relativePath }: ProjectReadFileInput): ProjectReadFileResult => {
    const full = relativePath.startsWith("/");
    const path = full ? relativePath : `${cwd}/${relativePath}`;
    const contents = files.get(path) ?? "";
    const editGrant = grantFor(path);
    return {
      relativePath,
      contents,
      byteLength: contents.length,
      truncated: false,
      ...(full && cwd === root
        ? {
            grantTarget: { path, workspaceRoot: root },
            ...(editGrant ? { writable: true, editGrant } : { canGrantEdit: true }),
          }
        : {}),
    };
  };
  const readAtom = Atom.family((key: string) =>
    Atom.make(() => AsyncResult.success(read(JSON.parse(key) as ProjectReadFileInput))).pipe(
      Atom.keepAlive,
    ),
  );
  const saved: Array<ProjectWriteFileInput> = [];
  stack.use(
    vi
      .spyOn(projectEnvironment, "readFile")
      .mockImplementation((({ input }: { input: ProjectReadFileInput }) =>
        readAtom(JSON.stringify({ cwd: input.cwd, relativePath: input.relativePath }))) as never),
  );
  stack.use(
    vi.spyOn(projectEnvironment.writeFile, "run").mockImplementation((async (
      _registry: unknown,
      { input }: { input: ProjectWriteFileInput },
    ) => {
      const { cwd, relativePath, contents } = input;
      if (cwd !== root || (relativePath.startsWith("/") && !grantFor(relativePath)))
        return AsyncResult.fail(`'${cwd}' is not a registered project.`);
      saved.push(input);
      files.set(relativePath.startsWith("/") ? relativePath : `${cwd}/${relativePath}`, contents);
      return AsyncResult.success({ relativePath });
    }) as never),
  );
  stack.use(
    vi
      .spyOn(projectEnvironment.allowOutsideEdits, "permissionAtom")
      .mockReturnValue(canGrantAtom as never),
  );
  stack.use(vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(configAtom as never));
  fixture.answer = (request) => {
    const { input } = request as {
      input?: { cwd?: string; relativePath?: string; scope?: string; grant?: { path: string } };
    };
    if (input?.scope === "file" && input.cwd === root && input.relativePath)
      setGrants([...grants, { kind: "file", path: input.relativePath }]);
    else if (input?.grant) setGrants(grants.filter(({ path }) => path !== input.grant!.path));
    return undefined;
  };
  const owned = stack.move();
  return {
    saved,
    setCanGrant: (value: boolean) => appAtomRegistry.set(canGrantAtom, value),
    [Symbol.dispose]: () => owned.dispose(),
  };
}

it("asks before a file outside every project can be edited, saves it, and takes that back", async () => {
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  const ref = dropdownTerminalRef(local);
  const path = "/home/local/notes.txt";
  const files = new Map([
    [path, "Buy milk"],
    ["/code/shop/todo.txt", "Ship it"],
  ]);
  using server = installHostFiles(files);
  fixture.projects = [project(local, "shop")];
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await chooseArea("e");
  await dropdownTerminal()
    .getByRole("option", { name: /Home folder/ })
    .click();
  await act(() => useRightPanelStore.getState().openFile(ref, "notes.txt"));

  const tile = dropdownTerminal();
  const editor = tile.getByLabelText("File contents");
  const reason = tile.getByText(
    "This file is outside every project, so it opens read-only until you allow editing.",
  );
  await expect.element(tile.getByText("Buy milk")).toBeVisible();
  await expect.element(reason).toBeVisible();
  await expect.element(editor).not.toBeInTheDocument();

  // Without the right to run terminals there is nothing to allow, and it says so.
  await act(() => server.setCanGrant(false));
  await expect
    .element(tile.getByText(/Editing it needs a connection that can write files and run terminals/))
    .toBeVisible();
  await act(() => server.setCanGrant(true));

  await tile.getByRole("button", { name: "Read-only" }).click();
  await page.getByRole("button", { name: "Allow editing…" }).click();
  const question = page.getByRole("alertdialog");
  await expect.element(question.getByText(/outside every project/)).toBeVisible();
  // That would be given to a project the user did not choose here.
  await expect
    .element(question.getByRole("button", { name: "Allow any file on this machine" }))
    .not.toBeInTheDocument();
  await question.getByRole("button", { name: "Allow this file" }).click();

  await expect.element(editor).toBeInTheDocument();
  await expect.element(reason).not.toBeInTheDocument();
  await act(() => (editor.element() as HTMLElement).focus());
  await vi.waitFor(() => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    expect((active as HTMLElement | null)?.isContentEditable).toBe(true);
  });
  await userEvent.keyboard("Today: ");
  await vi.waitFor(() => expect(files.get(path)).toBe("Today: Buy milk"));
  expect(server.saved.at(-1)).toMatchObject({ cwd: "/code/shop", relativePath: path });

  await tile.getByRole("button", { name: "Editable outside your projects" }).click();
  await page.getByRole("button", { name: "Turn off editing" }).click();
  await expect.element(editor).not.toBeInTheDocument();
  await expect.element(reason).toBeVisible();
  expect(files.get(path)).toBe("Today: Buy milk");

  // A project's own file needs no permission.
  await act(() => useRightPanelStore.getState().openFile(ref, "/code/shop/todo.txt"));
  await expect.element(tile.getByText("Ship it")).toBeVisible();
  await expect.element(editor).toBeInTheDocument();
});

it("asks whose Library to show, and Escape leads back to the areas", async () => {
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  fixture.threads = [
    { id: "other", title: "Shop release" },
    { id: "price", title: "Price check" },
  ];
  const ref = dropdownTerminalRef(local);
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await chooseArea("k");
  const question = dropdownTerminal().getByRole("group", { name: "Library of which thread?" });
  const field = question.getByRole("combobox");
  await expect.element(field).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(question).not.toBeInTheDocument();
  expect(keyboardIn()).toBe("chooser");

  // The first letter typed after the area's own belongs to the search.
  await userEvent.keyboard("kprice");
  await expect.element(field).toHaveValue("price");
  await question.getByRole("option", { name: /Price check/ }).click();
  const tab = `view:library-everything:${scopedThreadKey({ environmentId: local, threadId: ThreadId.make("price") })}`;
  await vi.waitFor(() => expect(keyboardIn()).toBe(tab));
  expect(tabsIn(ref)).toEqual(["terminal:term-1", tab]);
});

it("goes on looking in all threads when its Library moves to the side panel", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  await using stack = new AsyncDisposableStack();
  const side = useToolSidebarStore.getState();
  stack.defer(() => {
    useToolSidebarStore.setState(side, true);
  });
  stack.defer(() => resetLibrarySearchForTests());
  stack.use(await renderOpenTerminal());
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await chooseArea("l");
  const field = dropdownTerminal().getByRole("searchbox", { name: "Search the Library" });
  await expect.element(field).toHaveAttribute("placeholder", "Search all threads");
  await userEvent.fill(field, "release");

  await dropdownTerminal()
    .getByRole("toolbar", { name: /^Move tile:.*Library/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to side panel" }).click();
  await expect.element(field).not.toBeInTheDocument();
  expect(librarySearchOf(null).store.getState()).toMatchObject({ text: "release", scope: "all" });
});

it("keeps its areas after closing and a reload, and its session while one is open", async () => {
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  const ref = dropdownTerminalRef(local);
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await chooseArea("c");
  await vi.waitFor(() => expect(keyboardIn()).toBe("view:calendar"));

  await pressMod("j");
  await expect.element(dropdownTerminal()).not.toBeInTheDocument();
  await pressMod("j");
  await vi.waitFor(() => expect(keyboardIn()).toBe("view:calendar"));
  await act(async () => {
    const saved = localStorage.getItem(useRightPanelStore.persist.getOptions().name!)!;
    useRightPanelStore.setState({ byThreadKey: {} });
    localStorage.setItem(useRightPanelStore.persist.getOptions().name!, saved);
    await useRightPanelStore.persist.rehydrate();
  });
  expect(tabsIn(ref)).toEqual(["terminal:term-1", "view:calendar"]);

  // Closing the last terminal leaves the area; closing the area ends the session.
  await closeFirstTerminal(ref);
  expect(tabsIn(ref)).toEqual(["view:calendar"]);
  await act(() => areaTile("view:calendar")!.focus());
  await userEvent.keyboard("{Control>}a{/Control}x");
  await expect
    .element(dropdownTerminal().getByRole("heading", { name: "Choose computer" }))
    .toBeVisible();
});

it("leaves nothing of an area behind when its session tab is closed", async () => {
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  const ref = dropdownTerminalRef(local);
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await chooseArea("c");
  await vi.waitFor(() => expect(keyboardIn()).toBe("view:calendar"));
  await dropdownTerminal().getByRole("button", { name: "New session tab", exact: true }).click();
  await userEvent.hover(dropdownTerminal().getByRole("button", { name: "Tab 1", exact: true }));
  await dropdownTerminal().getByRole("button", { name: "Close tab Tab 1" }).click();
  await page
    .getByRole("dialog", { name: "Confirm close tab Tab 1" })
    .getByRole("button", { name: "Close tab", exact: true })
    .click();
  await vi.waitFor(() =>
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces,
    ).toEqual([]),
  );
});

it("keeps every tile readable once areas share the row, and scrolls to the one in use", async () => {
  const { innerWidth, innerHeight } = window;
  await using stack = new AsyncDisposableStack();
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1100, 800);
  using _environment = installFakeEnvironment([]);
  setup();
  stack.use(await renderOpenTerminal());
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  for (const [letter, tab] of [
    ["c", "view:calendar"],
    ["f", "view:inbox"],
    ["u", "view:usage"],
    ["a", "view:automations"],
  ] as const) {
    await chooseArea(letter);
    await vi.waitFor(() => expect(keyboardIn()).toBe(tab));
  }
  const width = (tab: string) => areaTile(tab)!.getBoundingClientRect().width;
  for (const tab of ["view:calendar", "view:inbox", "view:usage", "view:automations"])
    expect(width(tab)).toBeGreaterThanOrEqual(280);
  expect(width("terminal:term-1")).toBeGreaterThanOrEqual(190);
  const right = () => areaTile("view:automations")!.getBoundingClientRect().right;
  await vi.waitFor(() => expect(right()).toBeLessThanOrEqual(window.innerWidth));
  expect(areaTile("terminal:term-1")!.getBoundingClientRect().left).toBeLessThan(0);
  await pressLeader();
  await userEvent.keyboard("1");
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await vi.waitFor(() =>
    expect(areaTile("terminal:term-1")!.getBoundingClientRect().left).toBeGreaterThanOrEqual(0),
  );
});

it("opens an area from the Areas menu beside the tile in use, or where it is dropped", async () => {
  const { innerWidth, innerHeight } = window;
  await using stack = new AsyncDisposableStack();
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1280, 800);
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  const ref = dropdownTerminalRef(local);
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  const menu = () => page.getByRole("dialog", { name: "Areas" });
  const areas = dropdownTerminal().getByRole("button", { name: "Areas", exact: true });
  await areas.click();
  await menu().getByRole("button", { name: "Calendar" }).click();
  await expect.element(menu()).not.toBeInTheDocument();
  await vi.waitFor(() => expect(keyboardIn()).toBe("view:calendar"));
  expect(tabsIn(ref)).toEqual(["terminal:term-1", "view:calendar"]);

  await areas.click();
  const shell = () => page.elementLocator(areaTile("terminal:term-1")!);
  // The desktop app's Chromium ends a drag whose source has left the pointer when dragstart is done.
  let sourceStaysUnderPointer: boolean | undefined;
  const watch = new AbortController();
  stack.defer(() => watch.abort());
  window.addEventListener(
    "dragstart",
    ({ target, clientX, clientY }) =>
      queueMicrotask(() => {
        sourceStaysUnderPointer =
          target instanceof Node && target.contains(document.elementFromPoint(clientX, clientY));
      }),
    { signal: watch.signal },
  );
  await userEvent.dragAndDrop(menu().getByRole("button", { name: "Channels" }), shell(), {
    targetPosition: { x: 8, y: 120 },
  });
  await vi.waitFor(() =>
    expect(tabsIn(ref)).toEqual(["view:inbox", "terminal:term-1", "view:calendar"]),
  );
  expect(sourceStaysUnderPointer).toBe(true);
  await expect.element(menu()).not.toBeInTheDocument();
  await vi.waitFor(() => expect(keyboardIn()).toBe("view:inbox"));
  // The shell went on running, and a click there types into it again.
  await shell().click({ position: { x: 40, y: 40 } });
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
});

const phones: DeviceServiceState = {
  hosts: [
    {
      id: "local",
      kind: "local",
      label: "This Mac",
      platforms: [{ platform: "ios", available: true }],
      hubInstalled: true,
      agentDeviceInstalled: true,
    },
  ],
  hostStatus: "ready",
  hostStatuses: { local: { status: "ready" } },
  devices: [
    {
      hostId: "local",
      id: "phone",
      name: "Phone",
      platform: "ios",
      version: "iOS 19",
      booted: true,
      physical: false,
    },
  ],
  sessions: [],
  onboardingCompleted: true,
  agentAccessEnabled: true,
  hubBasePath: "/api/device-hub",
  revision: 1,
};

it("opens a device in a tile, and lets go of it with the tile without powering it off", async () => {
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  const ref = dropdownTerminalRef(local);
  using _devices = vi
    .spyOn(deviceEnvironment, "state")
    .mockReturnValue(Atom.make(AsyncResult.success(phones)).pipe(Atom.keepAlive) as never);
  using _shell = vi
    .spyOn(environmentShell, "stateValueAtom")
    .mockReturnValue(Atom.make({ status: "live" }).pipe(Atom.keepAlive) as never);
  using _session = vi
    .spyOn(environmentSession, "sessionStateAtom")
    .mockReturnValue(
      Atom.make(
        AsyncResult.success({ authenticated: true, scopes: [AuthOrchestrationOperateScope] }),
      ).pipe(Atom.keepAlive) as never,
    );
  const session = { threadId: ref.threadId, hostId: "local", deviceId: "phone", openedAt: "now" };
  const closed: unknown[] = [];
  using _list = vi
    .spyOn(deviceEnvironment.list, "run")
    .mockImplementation((async () => AsyncResult.success({ sessions: [session] })) as never);
  using _close = vi.spyOn(deviceEnvironment.close, "run").mockImplementation((async (
    _registry: unknown,
    input: unknown,
  ) => {
    closed.push(input);
    return AsyncResult.success(undefined);
  }) as never);
  const isOpening = (input: unknown) => JSON.stringify(input).includes('"platform":"ios"');
  const opened = { _tag: "Success", value: session };
  const request = {
    environmentId: local,
    input: { threadId: ref.threadId, hostId: "local", deviceId: "phone" },
  };
  const surfaces = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces;
  fixture.answer = (input) => (isOpening(input) ? Promise.resolve(opened) : undefined);
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));

  await chooseArea("v");
  const openPhone = dropdownTerminal().getByRole("button", { name: "Open Phone" });
  await openPhone.click();
  await vi.waitFor(() =>
    expect(surfaces()).toContainEqual(
      expect.objectContaining({
        kind: "device",
        target: expect.objectContaining({ deviceId: "phone" }),
      }),
    ),
  );
  expect(fixture.sent).toContainEqual({
    ...request,
    input: { ...request.input, platform: "ios" },
  });
  // Choosing Devices again leads to the open one, by keys that still reach the drop-down.
  await chooseArea("v");
  expect(surfaces().filter(({ kind }) => kind === "device")).toHaveLength(1);
  expect(closed).toEqual([]);

  const closeTile = async () => {
    await userEvent.hover(areaTile("device")!);
    await dropdownTerminal().getByRole("button", { name: "Close tile" }).last().click();
    await vi.waitFor(() => expect(surfaces().some(({ kind }) => kind === "device")).toBe(false));
  };
  await closeTile();
  await vi.waitFor(() => expect(closed).toEqual([request]));

  // One that starts only after its tile has closed is let go too, and brings no tile back.
  let start = (_result: unknown) => {};
  const started = new Promise<unknown>((resolve) => (start = resolve));
  fixture.answer = (input) => (isOpening(input) ? started : undefined);
  await page.elementLocator(areaTile("terminal:term-1")!).click({ position: { x: 40, y: 40 } });
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await chooseArea("v");
  await openPhone.click();
  await closeTile();
  expect(closed).toEqual([request]);
  await act(async () => start(opened));
  await vi.waitFor(() => expect(closed).toEqual([request, request]));
  expect(surfaces().some(({ kind }) => kind === "device")).toBe(false);
});

it("drops the Library from the Areas menu without the side panel's search", async () => {
  const { innerWidth, innerHeight } = window;
  await using stack = new AsyncDisposableStack();
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1280, 800);
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  const side = useToolSidebarStore.getState();
  stack.defer(() => {
    useToolSidebarStore.setState(side, true);
  });
  stack.defer(() => resetLibrarySearchForTests());
  useToolSidebarStore.setState({ open: true, view: "links" });
  librarySearchOf(null).store.setState({ text: "release", kinds: ["document"] });
  stack.use(await renderOpenTerminal());
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));

  await dropdownTerminal().getByRole("button", { name: "Areas", exact: true }).click();
  await userEvent.dragAndDrop(
    page
      .getByRole("dialog", { name: "Areas" })
      .getByRole("button", { name: "Library", exact: true }),
    page.elementLocator(areaTile("terminal:term-1")!),
    { targetPosition: { x: 8, y: 120 } },
  );
  await vi.waitFor(() => expect(keyboardIn()).toBe("view:library-everything"));
  expect(tabsIn(dropdownTerminalRef(local))).toEqual([
    "view:library-everything",
    "terminal:term-1",
  ]);
  await expect
    .element(dropdownTerminal().getByRole("searchbox", { name: "Search the Library" }))
    .toHaveValue("");
});

it("says what a computer does not offer, and keeps such a tile in its place", async () => {
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  const ref = dropdownTerminalRef(local);
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await chooseArea("p");
  // Only the desktop app shows a browser.
  await expect
    .element(dropdownTerminal().getByRole("button", { name: "Browser" }))
    .toHaveAttribute("aria-disabled", "true");
  // This connection may not read it, so its letter does nothing.
  const throughput = dropdownTerminal().getByRole("button", { name: "Throughput" });
  await expect.element(throughput).toHaveAttribute("aria-disabled", "true");
  await expect.element(throughput).toHaveAccessibleDescription("Not available on this computer");
  await expect
    .element(dropdownTerminal().getByRole("button", { name: "Notes" }))
    .toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("c");
  await vi.waitFor(() => expect(keyboardIn()).toBe("view:calendar"));
  await act(() => useRightPanelStore.getState().openView(ref, "throughput", null));
  await expect
    .element(dropdownTerminal().getByText("Throughput is not available on this connection."))
    .toBeVisible();
  expect(tabsIn(ref).join(" ")).toContain("view:throughput");
});

it("leaves F6 to the program in it, leads to an urgent alert with Ctrl+F6, and stays open", async () => {
  using _environment = installFakeEnvironment([]);
  setup();
  await using _terminal = await renderOpenTerminal();
  const input = dropdownTerminal().getByRole("textbox", { name: "Terminal input" });
  await expect.element(input).toHaveFocus();
  using stack = new DisposableStack();
  stack.defer(registerWorkspaceFocusCommands({ state: { matches: [] } } as never));
  const alert = document.body.appendChild(document.createElement("button"));
  stack.defer(() => alert.remove());
  alert.dataset.incidentSize = "large";
  alert.style.cssText = "position:fixed;bottom:0;right:0;width:40px;height:40px;z-index:125";
  await userEvent.keyboard("{F6}");
  await vi.waitFor(() => expect(JSON.stringify(fixture.sent)).toContain("\\u001b[17~"));
  await expect.element(input).toHaveFocus();
  await userEvent.keyboard("{Control>}{F6}{/Control}");
  expect(document.activeElement).toBe(alert);
  await userEvent.click(alert);
  // The key closes it only if the click did not.
  await pressMod("j");
  await expect.element(dropdownTerminal()).not.toBeInTheDocument();
});

it("keeps an open chooser when the last terminal closes, and ends the session from it", async () => {
  using _environment = installFakeEnvironment([]);
  const { local } = setup();
  const ref = dropdownTerminalRef(local);
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await chooseArea();
  await closeFirstTerminal(ref);
  await expect.element(dropdownTerminal().getByText("Choose an area")).toBeVisible();
  await act(() =>
    dropdownTerminal().element().querySelector<HTMLElement>("[data-tile-chooser]")!.focus(),
  );
  await userEvent.keyboard("{Escape}");
  await expect
    .element(dropdownTerminal().getByRole("heading", { name: "Choose computer" }))
    .toBeVisible();
});

/**
 * The chat behind the drop-down: a message box that had the keyboard before, with the app's own
 * focus recovery and the letters it takes when nothing else does.
 */
function installChatBehind() {
  using stack = new DisposableStack();
  const area = document.createElement("div");
  Object.assign(area.dataset, { workspaceArea: "composer", workspaceOrder: "2" });
  area.tabIndex = -1;
  const message = area.appendChild(document.createElement("textarea"));
  message.setAttribute("aria-label", "Message");
  message.dataset.workspaceFocusDefault = "";
  document.body.prepend(area);
  stack.defer(() => area.remove());
  stack.defer(startWorkspaceFocus());
  const listening = new AbortController();
  stack.defer(() => listening.abort());
  window.addEventListener(
    "keydown",
    (event) => {
      if (!shouldTypeToFocusComposer(event)) return;
      event.preventDefault();
      message.value += event.key;
      message.focus();
    },
    { capture: true, signal: listening.signal },
  );
  message.focus();
  const owned = stack.move();
  return { message, [Symbol.dispose]: () => owned.dispose() };
}

/** Types as a person would next, and checks that none of it reached the message box. */
async function expectTypingStaysInDropdown(message: HTMLTextAreaElement, after: string) {
  await vi.waitFor(() => expect(document.activeElement, after).not.toBe(document.body));
  await userEvent.keyboard("xyz");
  expect(message.value, after).toBe("");
  expect(document.activeElement, after).not.toBe(message);
  expect(dropdownTerminal().element().contains(document.activeElement), after).toBe(true);
}

it("keeps the keyboard when any of its tiles closes", async () => {
  using _environment = installFakeEnvironment([]);
  using chat = installChatBehind();
  const { local } = setup();
  const ref = dropdownTerminalRef(local);
  fixture.notesOffered = true;
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  const areas = { Files: "e", Notes: "n", "Pull requests": "r", Calendar: "c", Devices: "v" };
  for (const [name, letter] of Object.entries(areas)) {
    await chooseArea(letter);
    const tab = await areaWithKeyboard(ref, name);
    await userEvent.hover(areaTile(tab)!);
    await dropdownTerminal().getByRole("button", { name: "Close tile" }).last().click();
    await vi.waitFor(() => expect(tabsIn(ref)).toEqual(["terminal:term-1"]));
    await expectTypingStaysInDropdown(chat.message, name);
  }

  // A chooser, and then the last tile of all.
  await chooseArea();
  await userEvent.keyboard("{Escape}");
  await expectTypingStaysInDropdown(chat.message, "a chooser");
  await closeFirstTerminal(ref);
  await expect
    .element(dropdownTerminal().getByRole("heading", { name: "Choose computer" }))
    .toBeVisible();
  await expectTypingStaysInDropdown(chat.message, "the last tile");
});

/** Room for two tiles side by side, both in reach of the mouse. */
async function wideWindow() {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1800, 900);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
}

it.each(["Close tile", "Minimize tile"])(
  "goes on in the shell, not on a button of its tile, after %s beside it",
  async (control) => {
    await using _size = await wideWindow();
    using _environment = installFakeEnvironment([]);
    using _chat = installChatBehind();
    const { local } = setup();
    await using _terminal = await renderOpenTerminal();
    await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
    await chooseArea("e");
    const tab = await areaWithKeyboard(dropdownTerminalRef(local));
    await userEvent.click(areaTile("terminal")!);
    await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
    await userEvent.hover(areaTile(tab)!);
    await dropdownTerminal().getByRole("button", { name: control }).last().click();
    await vi.waitFor(() => expect(areaTile(tab)?.getClientRects().length ?? 0).toBe(0));
    await vi.waitFor(() => expect(document.activeElement).toBeInstanceOf(HTMLTextAreaElement));
    expect(keyboardIn()).toBe("terminal:term-1");
  },
);

it.each([
  { way: "its letter", clicks: true },
  { way: "the Areas menu", clicks: true },
  { way: "its letter", clicks: false },
])(
  "gives an area opened by $way the keyboard in a late frame, unless the shell was clicked first: $clicks",
  async ({ way, clicks }) => {
    await using _size = await wideWindow();
    using _environment = installFakeEnvironment([]);
    const { local } = setup();
    await using _terminal = await renderOpenTerminal();
    await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
    if (way === "its letter") await chooseArea();
    else await dropdownTerminal().getByRole("button", { name: "Areas", exact: true }).click();
    const inMenu = page
      .getByRole("dialog", { name: "Areas" })
      .getByRole("button", { name: "Files" });
    if (way !== "its letter") await expect.element(inMenu).toBeVisible();

    // Holds back every frame asked for from here on, as a stalled app does.
    const askForFrame = window.requestAnimationFrame;
    const nextFrame = () => new Promise<number>((resolve) => askForFrame(resolve));
    const late: FrameRequestCallback[] = [];
    using frames = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => late.push(callback));
    if (way === "its letter") await userEvent.keyboard("e");
    else await inMenu.click({ force: true });
    await vi.waitFor(() => expect(areaTile("files")?.getClientRects()).toHaveLength(1));
    if (clicks) {
      await userEvent.click(areaTile("terminal")!, { force: true });
      expect(keyboardIn()).toBe("terminal:term-1");
    }
    frames.mockRestore();
    const time = await nextFrame();
    await act(() => late.forEach((callback) => callback(time)));
    if (clicks) {
      await nextFrame();
      expect(keyboardIn()).toBe("terminal:term-1");
    } else await areaWithKeyboard(dropdownTerminalRef(local));
  },
);

it.each(["Areas", "the session list"])(
  "leaves the keyboard where a click beside %s put it",
  async (menu) => {
    await using _size = await wideWindow();
    using _environment = installFakeEnvironment([]);
    setup();
    await using _terminal = await renderOpenTerminal();
    await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
    await chooseArea("e");
    const search = dropdownTerminal().getByPlaceholder("Search projects or type a path...");
    await expect.element(search).toBeVisible();
    await userEvent.click(areaTile("terminal")!);
    await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
    await (
      menu === "Areas"
        ? dropdownTerminal().getByRole("button", { name: "Areas", exact: true })
        : sessionPicker()
    ).click();
    await vi.waitFor(() =>
      expect(document.activeElement?.closest("[data-dropdown-session-menu]")).not.toBeNull(),
    );
    // At its start, which no menu covers.
    await search.click({ position: { x: 4, y: 8 } });
    await vi.waitFor(() =>
      expect(document.querySelector("[data-dropdown-session-menu]")).toBeNull(),
    );
    await userEvent.keyboard("abc");
    await expect.element(search).toHaveValue("abc");
  },
);

it("keeps the keyboard when a menu or a dialog closes", async () => {
  using _environment = installFakeEnvironment([]);
  using chat = installChatBehind();
  const { local } = setup();
  const ref = dropdownTerminalRef(local);
  using _devices = vi
    .spyOn(deviceEnvironment, "state")
    .mockReturnValue(
      Atom.make(
        AsyncResult.success({ ...phones, onboardingCompleted: false, hostStatus: "disabled" }),
      ).pipe(Atom.keepAlive) as never,
    );
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));

  // The tile in use goes on, not the button in the bar, where letters do nothing.
  const inTile = () => vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  await sessionPicker().click();
  await userEvent.keyboard("{Escape}");
  await inTile();
  await expectTypingStaysInDropdown(chat.message, "the session list");
  await dropdownTerminal().getByRole("button", { name: "Areas", exact: true }).click();
  await userEvent.keyboard("{Escape}");
  await inTile();
  await expectTypingStaysInDropdown(chat.message, "the Areas menu");

  // Its tile goes with the question, so nothing that had the keyboard is left.
  await dropdownTerminal().getByRole("button", { name: "Areas", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Areas" })
    .getByRole("button", { name: "Devices" })
    .click();
  const setupDevices = page.getByRole("dialog", { name: "Set up devices" });
  await setupDevices.getByRole("button", { name: "Cancel" }).click();
  await vi.waitFor(() => expect(tabsIn(ref)).toEqual(["terminal:term-1"]));
  await inTile();
  await expectTypingStaysInDropdown(chat.message, "Set up devices");

  await chooseArea("v");
  await setupDevices.getByRole("button", { name: "Cancel" }).click();
  await inTile();

  // Under load a closing dialog hands the keyboard to its button only after the tile has it.
  const areasButton = dropdownTerminal()
    .getByRole("button", { name: "Areas", exact: true })
    .element() as HTMLElement;
  areasButton.focus();
  await inTile();
  await expectTypingStaysInDropdown(chat.message, "a late return to the button");
  // What the user went to meanwhile wins.
  await chooseArea("e");
  const search = dropdownTerminal().getByPlaceholder("Search projects or type a path...");
  await search.click();
  areasButton.focus();
  await expect.element(search).toHaveFocus();

  // The bar stays within reach for whoever goes there.
  const expand = dropdownTerminal().getByRole("button", { name: "Fill the window" });
  await expand.click();
  await userEvent.keyboard("{Tab}");
  await expect
    .element(dropdownTerminal().getByRole("button", { name: "Pin drop-down terminal" }))
    .toHaveFocus();
  await dropdownTerminal().getByRole("button", { name: "Restore drop-down height" }).click();
});

it("lets the keyboard go to the chat when the user clicks there, and keeps it from returning by itself", async () => {
  using _environment = installFakeEnvironment([]);
  using chat = installChatBehind();
  localStorage.setItem("weave:dropdown-terminal-pinned", "true");
  using _pinned = {
    [Symbol.dispose]: () => localStorage.removeItem("weave:dropdown-terminal-pinned"),
  };
  setup();
  await using _terminal = await renderOpenTerminal();
  await vi.waitFor(() => expect(keyboardIn()).toBe("terminal:term-1"));
  // Something behind takes the keyboard without being asked to.
  chat.message.focus();
  await expectTypingStaysInDropdown(chat.message, "an uninvited message box");

  Object.assign(chat.message.style, { position: "fixed", bottom: "0", left: "0", height: "40px" });
  await userEvent.click(chat.message);
  await userEvent.keyboard("xyz");
  expect(chat.message.value).toBe("xyz");
  await expect.element(dropdownTerminal()).toBeVisible();
});
