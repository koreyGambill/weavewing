import appCss from "../index.css?inline";
import { useSensor } from "@dnd-kit/core";
import type { Atom } from "effect/reactivity";
import {
  BearerConnectionTarget,
  type EnvironmentServerConfig,
} from "@weave/client-runtime/connection";
import * as shelfHooks from "../state/olderSettledShelf";
import { createWorkspaceFocusController, workspaceAreaProps } from "../lib/workspaceFocus";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  GroupId,
  GroupMembershipId,
  type GroupProjection,
  ThreadId,
  type ScopedThreadRef,
} from "@weave/contracts";
import { isMacPlatform } from "@weave/shared/keybindings";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { desktopLocalConnectionId } from "../connection/desktopLocal";
import { openCommandPalette } from "../commandPaletteBus";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import * as scratchProject from "../hooks/useScratchProject";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { AppAtomRegistryProvider, appAtomRegistry } from "../rpc/atomRegistry";
import { useProjects, useServerConfigs, useQuietThreadShells } from "../state/entities";
import {
  useCatalogEnvironmentIds,
  useEnvironmentMachines,
  useEnvironments,
} from "../state/environments";
import { useLongSilences } from "../state/silentEnvironments";
import { useComposerDraftStore } from "../composerDraftStore";
import { ConfirmDialogHost } from "./ConfirmDialogHost";
import { ThreadMenuHost } from "./ThreadMenu";
import { useUiStateStore } from "../uiStateStore";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import type { Project } from "../types";
import { DEFAULT_SIDEBAR_LIST } from "./sidebar/sidebarFields";
import { updateSidebarSetting } from "../hooks/useSidebarList";
import Sidebar from "./Sidebar";
import { THREAD_JUMP_HINT_SHOW_DELAY_MS } from "./Sidebar.logic";
import { THREAD_SIDEBAR_MIN_WIDTH } from "./threadSidebarWidth";
import { useThreadRunningTerminalIds } from "../state/terminalSessions";
import { SortableThreadRow } from "./sidebar/SidebarThreadRow";
import { sidebarGroupProjectionsAtom } from "../state/groups";
import { waitingCardsEnvironmentIdsAtom } from "../state/threadQuestions";
import { Sidebar as SidebarFrame, SidebarProvider } from "./ui/sidebar";

vi.mock(import("../state/olderSettledShelf"), async (original) => {
  const actual = await original();
  return { ...actual, useOlderSettledShelf: vi.fn(actual.useOlderSettledShelf) };
});
vi.mock(import("../state/groups"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    sidebarGroupProjectionsAtom: Atom.make(new Map<EnvironmentId, GroupProjection>()),
  };
});
vi.mock("../state/entities", { spy: true });
vi.mock("../state/terminalSessions", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../state/silentEnvironments", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useScratchProject", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("./sidebar/SidebarThreadRow", { spy: true });
vi.mock("@dnd-kit/core", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock(import("../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@weave/shared/keybindings");
  // The desktop defaults: holding Mod alone already matches a thread jump.
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+1", command: "thread.jump.1" },
    { key: "mod+2", command: "thread.jump.2" },
  ]);
  return { ...(await original()), primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
vi.mock(import("../state/threadQuestions"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    waitingCardsEnvironmentIdsAtom: Atom.make<ReadonlyArray<EnvironmentId>>([]),
  };
});
vi.mock(import("../state/shell"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  // Every computer here can be reached.
  const live = { has: () => true } as unknown as ReadonlySet<EnvironmentId>;
  return { ...(await original()), liveShellEnvironmentIdsAtom: Atom.make(live) };
});
vi.mock("../composerDraftStore", { spy: true });
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

function installGroupProjection(
  stack: DisposableStack,
  host: Project,
  threadId: ReturnType<typeof ThreadId.make>,
  name: string,
) {
  const id = GroupId.make("7e55ef0d-0180-4ab8-a104-29d9aaf6db8e");
  const date = "2026-01-01T00:00:00.000Z";
  const projection: GroupProjection = {
    sequence: 1,
    groups: [
      {
        id,
        name,
        parentId: null,
        kind: "group",
        order: 0,
        homeProject: { environmentId: host.environmentId, projectId: host.id },
        notes: "",
        notesEditedAt: null,
        status: null,
        statusChangedAt: null,
        leadThread: null,
        trackerLinks: [],
        briefRef: null,
        createdAt: date,
        updatedAt: date,
      },
    ],
    memberships: [
      {
        id: GroupMembershipId.make("2bd450fc-df23-4456-95b1-afd8dbac62b1"),
        groupId: id,
        order: 0,
        relation: "member",
        addedBy: { kind: "user" },
        thread: scopeThreadRef(host.environmentId, threadId),
        createdAt: date,
        updatedAt: date,
      },
    ],
  };
  const atom = sidebarGroupProjectionsAtom as ReturnType<
    typeof import("effect/reactivity").Atom.make<Map<EnvironmentId, GroupProjection>>
  >;
  stack.defer(appAtomRegistry.mount(atom));
  appAtomRegistry.set(atom, new Map([[host.environmentId, projection]]));
  stack.defer(() => appAtomRegistry.set(atom, new Map()));
}

describe("sidebar header new thread", () => {
  it.each([
    {
      mode: "normal",
      current: false,
      button: "New thread in idle",
      tooltip: "New thread in idle",
      opens: "default place",
    },
    {
      mode: "by project",
      current: false,
      button: "New thread in idle",
      tooltip: "New thread in idle",
      opens: "default place",
    },
    {
      mode: "by project",
      current: true,
      button: "New thread in active",
      tooltip: "New thread in active",
      opens: "current project",
    },
    {
      mode: "by project",
      current: false,
      button: "New thread in current project",
      tooltip: "No current project, so this starts in idle",
      opens: "default place",
    },
  ] as const)("$mode sidebar, current=$current: $button opens the $opens", async (scenario) => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarList: {
        ...DEFAULT_SIDEBAR_LIST,
        group: scenario.mode === "by project" ? "project" : "arcs",
      },
    });
    const projects = [project("active"), project("idle")];
    const currentProjectRef = {
      environmentId: projects[0]!.environmentId,
      projectId: projects[0]!.id,
    };
    const startThread = vi.fn().mockResolvedValue(null);
    const startDefaultPlace = vi.fn().mockResolvedValue(true);
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: scenario.current
        ? (makeThreadFixture({
            environmentId: currentProjectRef.environmentId,
            projectId: currentProjectRef.projectId,
          }) as never)
        : null,
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: null,
    });
    // The resolver says New thread goes to "idle"; the tooltip and the click must agree.
    vi.mocked(scratchProject.useDefaultPlace).mockReturnValue({
      place: {
        kind: "project",
        projectRef: { environmentId: projects[1]!.environmentId, projectId: projects[1]!.id },
        unavailable: null,
      },
      label: "idle",
      folderLabelFor: () => null,
    });
    vi.mocked(scratchProject.readScratchProjectActions).mockReturnValue({
      startDefaultPlace,
    } as never);
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    const button = screen.getByRole("button", { name: scenario.button, exact: true });
    await userEvent.hover(button);
    await expect.element(screen.getByText(scenario.tooltip)).toBeVisible();
    await userEvent.click(button);

    expect(openCommandPalette).not.toHaveBeenCalled();
    if (scenario.opens === "current project") {
      expect(startThread).toHaveBeenCalledExactlyOnceWith(currentProjectRef);
      expect(startDefaultPlace).not.toHaveBeenCalled();
    } else {
      await vi.waitFor(() => expect(startDefaultPlace).toHaveBeenCalledOnce());
      expect(startThread).not.toHaveBeenCalled();
    }
  });
});

function threadShell(projectId: ProjectId, index: number): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    id: ThreadId.make(`thread-${index}`),
    projectId,
    title: `Thread ${index}`,
  });
}

it("opens the detail stream on row intent and releases it after leaving", async () => {
  const activeProject = project("active");
  const thread = threadShell(activeProject.id, 0);
  vi.mocked(useProjects).mockReturnValue([activeProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
  const row = screen.getByRole("button", { name: /^Thread 0/ }).element();
  using _timers = fakeTimers();
  const release = vi.fn();
  const mount = appAtomRegistry.mount.bind(appAtomRegistry);
  const detailMount = vi.fn(() => release);
  using _mount = vi
    .spyOn(appAtomRegistry, "mount")
    .mockImplementation((atom) =>
      atom.label?.[0].startsWith("environment-thread-state:") ? detailMount() : mount(atom),
    );
  const pointer = (type: string) =>
    act(() => row.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" })));

  await pointer("pointerover");
  await pointer("pointerout");
  await act(() => vi.advanceTimersByTime(150));
  expect(detailMount).not.toHaveBeenCalled();

  await pointer("pointerover");
  await act(() => vi.advanceTimersByTime(150));
  expect(detailMount).toHaveBeenCalledOnce();
  await pointer("pointerout");
  expect(release).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTime(1_000));
  expect(release).toHaveBeenCalledOnce();

  await pointer("pointerdown");
  expect(detailMount).toHaveBeenCalledTimes(2);
  await screen.unmount();
  expect(release).toHaveBeenCalledTimes(2);
});

it.each(["compact", "detailed"] as const)(
  "fits %s rows and the search field inside the narrowest sidebar",
  async (density) => {
    const activeProject = project("Project with a long workspace name");
    const threads = [0, 1, 2].map((index) => ({
      ...threadShell(activeProject.id, index),
      title: `Late billing hold ${index}: close the mid-heartbeat gap`,
      hasPendingUserInput: index === 1,
    }));
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    using restore = new DisposableStack();
    const previousSettings = getClientSettings();
    restore.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarList: { ...DEFAULT_SIDEBAR_LIST, density },
    });

    await using screen = await render(
      <AppAtomRegistryProvider>
        <style>{appCss}</style>
        <SidebarProvider
          style={
            {
              height: 700,
              minHeight: 700,
              "--sidebar-width": `${THREAD_SIDEBAR_MIN_WIDTH}px`,
            } as React.CSSProperties
          }
        >
          <SidebarFrame collapsible="none">
            <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
          </SidebarFrame>
        </SidebarProvider>
      </AppAtomRegistryProvider>,
    );
    await expect.element(screen.getByText(threads[2]!.title, { exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("img", { name: "Needs you: 1 question for you" }))
      .toBeVisible();
    for (const thread of threads) {
      const row = screen
        .getByText(thread.title, { exact: true })
        .element()
        .closest<HTMLElement>("[data-sidebar-row]")!;
      const edge = row.getBoundingClientRect().right;
      for (const element of row.querySelectorAll<HTMLElement>("*")) {
        const box = element.getBoundingClientRect();
        if (box.width === 0) continue;
        expect
          .soft(box.right, `${thread.title}: ${element.tagName} ${element.className}`)
          .toBeLessThanOrEqual(edge + 0.5);
      }
    }
    const search = screen
      .getByRole("combobox", { name: "Search threads" })
      .element() as HTMLInputElement;
    const probe = document.createElement("span");
    probe.style.font = getComputedStyle(search).font;
    probe.style.whiteSpace = "pre";
    probe.textContent = search.placeholder;
    document.body.append(probe);
    restore.defer(() => probe.remove());
    expect(probe.getBoundingClientRect().width).toBeLessThanOrEqual(search.clientWidth);
  },
);

it("alternates the current thread border color only on ordinary row clicks", async () => {
  await page.viewport(1280, 800);
  const activeProject = project("active");
  const threads = [threadShell(activeProject.id, 0), threadShell(activeProject.id, 1)];
  vi.mocked(useProjects).mockReturnValue([activeProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  const setRoute = (threadId: ThreadId) =>
    vi.mocked(useThreadRouteTarget).mockReturnValue({
      kind: "server",
      threadRef: { environmentId: activeProject.environmentId, threadId },
    });
  setRoute(threads[0]!.id);
  const sidebar = () => (
    <>
      <style>{appCss}</style>
      <SidebarProvider>
        <SidebarFrame collapsible="none" className="h-80">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarFrame>
      </SidebarProvider>
    </>
  );
  await using screen = await render(sidebar());
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
  const first = screen.getByRole("button", { name: /^Thread 0/ });
  const second = screen.getByRole("button", { name: /^Thread 1/ });
  await expect.element(second).toHaveStyle({ boxShadow: "none" });
  const expectBorder = async (active: typeof first, color: "green" | "yellow") => {
    const tint = getComputedStyle(document.documentElement)
      .getPropertyValue(`--weavewing-${color}`)
      .trim();
    await vi.waitFor(() => {
      const activeStyle = getComputedStyle(active.element());
      const inactiveStyle = getComputedStyle((active === first ? second : first).element());
      expect(activeStyle.getPropertyValue("--tw-ring-color").trim()).toBe(tint);
      expect(inactiveStyle.getPropertyValue("--tw-ring-color").trim()).not.toBe(tint);
      expect(activeStyle.outlineStyle).toBe("none");
    });
  };

  await userEvent.click(first);
  await expectBorder(first, "green");
  await userEvent.click(first);
  await expectBorder(first, "yellow");

  await userEvent.click(second, {
    modifiers: [isMacPlatform(navigator.platform) ? "Meta" : "Control"],
  });
  expect(navigate).toHaveBeenCalledTimes(2);
  await expectBorder(first, "yellow");

  await act(() => second.element().focus());
  await userEvent.keyboard("{Enter}");
  expect(navigate).toHaveBeenCalledTimes(3);
  setRoute(threads[1]!.id);
  await screen.rerender(sidebar());
  await expect.element(second).toHaveAttribute("aria-current", "page");
  await expect.element(second).toHaveFocus();
  await expectBorder(second, "yellow");

  await userEvent.click(second);
  await expectBorder(second, "green");

  const search = screen.getByRole("combobox", { name: "Search threads" });
  await userEvent.fill(search, "Thread 1");
  const result = screen.getByRole("option", { name: /^Thread 1/ });
  const green = getComputedStyle(document.documentElement)
    .getPropertyValue("--weavewing-green")
    .trim();
  await vi.waitFor(() => {
    expect(getComputedStyle(result.element()).getPropertyValue("--tw-ring-color").trim()).toBe(
      green,
    );
  });
  await userEvent.click(result);
  await expectBorder(second, "yellow");

  await userEvent.fill(search, "Thread 1");
  await expect.element(result).toHaveAttribute("aria-current", "page");
  await userEvent.keyboard("{Enter}");
  await expectBorder(second, "yellow");
});

describe("sidebar render isolation", () => {
  // regression: #33100 Cmd+J re-rendered every sidebar row, which took hundreds of ms with many threads
  it("does not re-render thread rows when a quick Mod shortcut opens and focuses the terminal", async () => {
    using _observer = stubGlobal("IntersectionObserver", undefined);
    using stack = new DisposableStack();
    const activeProject = project("active");
    const threads = Array.from({ length: 5 }, (_, index) => threadShell(activeProject.id, index));
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    threads.unshift(threadShell(activeProject.id, 100));
    // A real wall-clock minute tick mid-test re-renders every row and reads as a leak.
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    const terminal = document.createElement("div");
    terminal.dataset.terminalOwner = "drawer";
    const terminalInput = document.createElement("textarea");
    terminal.append(terminalInput);
    document.body.append(terminal);
    stack.defer(() => terminal.remove());
    stack.defer(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, false));
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 4").first()).toBeInTheDocument();
    const rowRenders = () => vi.mocked(SortableThreadRow).mock.calls.length;

    const unaffectedRows = new Set(threads.slice(-2).map((thread) => thread.id));
    const unaffectedRenders = () =>
      vi
        .mocked(useThreadRunningTerminalIds)
        .mock.calls.filter(([ref]) => ref.threadId !== null && unaffectedRows.has(ref.threadId))
        .length;
    const beforeSwitch = unaffectedRenders();
    expect(beforeSwitch).toBeGreaterThan(0);
    const sensorCallsBeforeSwitch = vi.mocked(useSensor).mock.calls.length;
    const nextRef = { ...routeThreadRef, threadId: threads[2]!.id };
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: nextRef });
    await screen.rerender(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    expect(unaffectedRenders() - beforeSwitch).toBe(0);
    const sensorOptions = vi
      .mocked(useSensor)
      .mock.calls.slice(sensorCallsBeforeSwitch - 1)
      .map(([, options]) => options);
    expect(sensorOptions.length).toBeGreaterThan(1);
    expect(
      new Set(sensorOptions).size,
      "a thread switch rebuilt the drag sensors, which re-renders every sortable row",
    ).toBe(1);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    await screen.rerender(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    using _timers = fakeTimers();
    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    const beforeShortcut = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, true));
    await act(() => terminalInput.focus());
    await userEvent.keyboard(`{/${modifier}}`);
    await act(() => terminalInput.blur());
    expect(
      rowRenders() - beforeShortcut,
      "thread rows re-rendered while opening the terminal with a quick Mod shortcut",
    ).toBe(0);

    const jumpLabelsSince = (start: number) =>
      vi
        .mocked(SortableThreadRow)
        .mock.calls.slice(start)
        .map(([props]) => props.jumpLabel)
        .filter((label) => label !== null);
    const beforeHold = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS));
    expect(jumpLabelsSince(beforeHold), "holding Mod showed no jump hints").toHaveLength(2);
    const beforeRelease = rowRenders();
    await userEvent.keyboard(`{/${modifier}}`);
    expect(rowRenders()).toBeGreaterThan(beforeRelease);
    expect(jumpLabelsSince(beforeRelease)).toEqual([]);
  });
});

describe("sidebar computer filter", () => {
  const laptop = EnvironmentId.make("laptop-env");
  const desk = EnvironmentId.make("desk-env");
  const laptopThreadId = ThreadId.make("laptop-1");
  const deskThreadId = ThreadId.make("desk-1");

  // Two servers on two computers, one project and one thread on each.
  function computerFixture(
    stack: DisposableStack,
    options: {
      routeThreadRef?: ScopedThreadRef;
      chosen?: readonly string[];
      desktop?: boolean;
      laptopTags?: readonly string[];
      deskNeedsYou?: boolean;
      /** Makes the desk thread a remote helper of the laptop one. */
      deskHelps?: boolean;
      noDeskThread?: boolean;
    } = {},
  ) {
    const projects = [
      { ...project("alpha"), environmentId: laptop },
      { ...project("beta"), environmentId: desk },
    ];
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      makeThreadFixture({
        environmentId: laptop,
        id: laptopThreadId,
        projectId: projects[0]!.id,
        title: "Laptop thread",
        tags: [...(options.laptopTags ?? [])],
      }),
      ...(options.noDeskThread
        ? []
        : [
            makeThreadFixture({
              environmentId: desk,
              id: deskThreadId,
              projectId: projects[1]!.id,
              title: "Desk thread",
              hasPendingUserInput: options.deskNeedsYou === true,
              ...(options.deskHelps
                ? {
                    delegatedFrom: {
                      environmentId: laptop,
                      threadId: laptopThreadId,
                      title: "Laptop thread",
                    },
                  }
                : {}),
            }),
          ]),
    ]);
    const routeThreadRef = options.routeThreadRef ?? {
      environmentId: laptop,
      threadId: ThreadId.make("laptop-route"),
    };
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [laptop, { hostname: "laptop", environment: { capabilities: {} } }],
        [desk, { hostname: "desk-pc", environment: { capabilities: {} } }],
      ]) as never,
    );
    stack.defer(() => vi.mocked(useServerConfigs).mockRestore());
    vi.mocked(useCatalogEnvironmentIds).mockReturnValue({ ids: [laptop, desk], ready: true });
    stack.defer(() => vi.mocked(useCatalogEnvironmentIds).mockRestore());
    stack.use(
      stubGlobal(
        "desktopBridge",
        options.desktop === false
          ? undefined
          : {
              getLocalEnvironmentEnabled: () => true,
              getLocalEnvironmentBootstraps: () => [],
              getClientSettings: async () => DEFAULT_CLIENT_SETTINGS,
            },
      ),
    );
    vi.mocked(useEnvironmentMachines).mockReturnValue(
      new Map([
        [laptop, "linux"],
        [desk, "linux"],
      ]),
    );
    stack.defer(() => vi.mocked(useEnvironmentMachines).mockRestore());
    vi.mocked(useEnvironments).mockReturnValue({
      isReady: true,
      environments: [
        {
          environmentId: laptop,
          label: "WSL",
          displayUrl: null,
          connection: { phase: "connected" },
          entry: {
            target: new BearerConnectionTarget({
              environmentId: laptop,
              label: "WSL",
              connectionId: desktopLocalConnectionId("wsl:Ubuntu"),
            }),
          },
        },
        {
          environmentId: desk,
          label: "Remote WSL",
          displayUrl: null,
          connection: { phase: "connected" },
          entry: {
            target: new BearerConnectionTarget({
              environmentId: desk,
              label: "Remote WSL",
              connectionId: "paired-wsl",
            }),
          },
        },
      ],
    } as never);
    stack.defer(() => vi.mocked(useEnvironments).mockRestore());
    vi.mocked(scratchProject.useDefaultPlace).mockReturnValue({
      place: { kind: "none" },
      label: null,
    } as never);
    // A choice already in the store is what a reload restores; the store test covers storage.
    useUiStateStore.getState().setSidebarEnvironmentScopeIds(options.chosen ?? []);
    stack.defer(() => useUiStateStore.getState().setSidebarEnvironmentScopeIds([]));
    stack.defer(() => useUiStateStore.getState().setSidebarProjectScopeKeys([]));
  }

  const sidebar = () => (
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>
  );
  // The filter's popup renders in a portal, outside the sidebar's container.
  const openFilter = (screen: { getByRole: typeof page.getByRole }) =>
    userEvent.click(screen.getByRole("button", { name: /^Filter threads/ }));
  const filterRow = (name: string) => page.getByRole("region", { name });

  it("lists servers under their computer and hides threads from servers left out", async () => {
    using stack = new DisposableStack();
    computerFixture(stack);
    await using screen = await render(sidebar());
    const laptopRow = screen
      .getByText("Laptop thread")
      .first()
      .element()
      .closest("[data-sidebar-row]");
    const deskRow = screen.getByText("Desk thread").first().element().closest("[data-sidebar-row]");
    expect(laptopRow).toHaveAttribute("aria-label", expect.stringContaining("On this computer"));
    expect(deskRow).toHaveAttribute("aria-label", expect.stringContaining("On another computer"));
    const arrow = (name: string) => screen.getByRole("button", { name, exact: true });
    await expect.element(arrow("On this computer")).toBeVisible();
    await expect.element(arrow("On another computer")).toBeVisible();
    expect(arrow("On this computer").element().getBoundingClientRect().left).toBe(
      arrow("On another computer").element().getBoundingClientRect().left,
    );

    const search = screen.getByRole("combobox", { name: "Search threads" });
    await userEvent.fill(search, "Laptop thread");
    await expect
      .element(screen.getByRole("option", { name: /^Laptop thread/ }))
      .toHaveAccessibleName(/On this computer/);
    await userEvent.fill(search, "Desk thread");
    await expect
      .element(screen.getByRole("option", { name: /^Desk thread/ }))
      .toHaveAccessibleName(/On another computer/);
    await userEvent.keyboard("{Escape}");

    await openFilter(screen);
    const computers = filterRow("Computers");
    const local = computers.getByRole("button", { name: "WSL", exact: true });
    await expect.element(local).toHaveAttribute("aria-description", "On this computer");
    expect(computers.getByRole("button", { name: "Remote WSL" }).element()).toHaveAttribute(
      "aria-description",
      "On another computer",
    );
    await userEvent.click(computers.getByRole("combobox", { name: "All computers" }));
    await expect.element(page.getByText("laptop", { exact: true })).toBeVisible();
    await expect.element(page.getByText("desk-pc", { exact: true })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(local);

    await expect.element(screen.getByText("Desk thread")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Laptop thread").first()).toBeVisible();
    expect(useUiStateStore.getState().sidebarEnvironmentScopeIds).toEqual([laptop]);
    await expect
      .element(screen.getByRole("button", { name: /^Filter threads.*computers: WSL/ }))
      .toBeInTheDocument();
  });

  it("marks threads of a server that has not answered for days and offers to remove it", async () => {
    using stack = new DisposableStack();
    computerFixture(stack, { desktop: false });
    vi.mocked(useLongSilences).mockReturnValue(new Map([[desk, "3d"]]));
    const drafts = useComposerDraftStore.getState();
    const deskDraft = scopeThreadRef(desk, deskThreadId);
    drafts.setPrompt(deskDraft, "Not sent yet");
    stack.defer(() => drafts.setPrompt(deskDraft, ""));
    stack.defer(() => vi.mocked(useLongSilences).mockRestore());
    await using screen = await render(
      <>
        {sidebar()}
        <ThreadMenuHost />
        <ConfirmDialogHost />
      </>,
    );
    const row = (title: string) =>
      screen.getByText(title).first().element().closest<HTMLElement>("[data-sidebar-row]")!;
    expect(row("Desk thread")).toMatchTextContent(/No answer for 3d/);
    expect(row("Laptop thread")).not.toMatchTextContent(/No answer/);
    // The mark takes the time's place in the title's line, so it never adds a line to the row.
    expect(screen.getByText("No answer for 3d").element().closest("div")).toMatchTextContent(
      /Desk thread/,
    );

    await userEvent.click(row("Laptop thread"), { button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Archive" })).toBeVisible();
    await expect.element(page.getByText(/from this device/)).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await userEvent.click(row("Desk thread"), { button: "right" });
    await userEvent.click(page.getByText("Remove Remote WSL from this device…"));
    // Nothing is forgotten until the user confirms.
    await expect.element(page.getByText("Remove Remote WSL from this device?")).toBeVisible();
    await expect.element(page.getByText(/permanently deletes 1 unsent draft for it/)).toBeVisible();
    await expect.element(page.getByText(/The threads on that server stay/)).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Remove and delete 1 unsent draft" }))
      .toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByText("Desk thread").first()).toBeVisible();
  });

  it("reports unknown computer locality when the browser has no desktop registration", async () => {
    using stack = new DisposableStack();
    computerFixture(stack, { desktop: false });
    await using screen = await render(sidebar());
    const row = screen.getByText("Laptop thread").first().element().closest("[data-sidebar-row]");
    expect(row).toHaveAttribute("aria-label", expect.stringContaining("Computer locality unknown"));

    await openFilter(screen);
    await expect
      .element(filterRow("Computers").getByRole("button", { name: "WSL", exact: true }))
      .toHaveAttribute("aria-description", "Computer locality unknown");
  });

  it("keeps a remembered choice, needs the project filter to match too, and clears it all", async () => {
    using stack = new DisposableStack();
    computerFixture(stack, { chosen: [laptop] });
    await using screen = await render(sidebar());
    await expect.element(screen.getByText("Laptop thread").first()).toBeVisible();
    await expect.element(screen.getByText("Desk thread")).not.toBeInTheDocument();

    // beta lives on the desk server, which the computer filter leaves out: nothing matches both.
    await openFilter(screen);
    const count = page.getByRole("dialog", { name: "Filter threads" }).getByRole("status");
    await expect.element(count).toHaveTextContent("1 of 2 open threads");
    await userEvent.click(filterRow("Projects").getByRole("button", { name: "beta" }));
    await expect.element(count).toHaveTextContent("0 of 2 open threads");
    await expect.element(screen.getByText("No open threads match the filters")).toBeVisible();
    await userEvent.click(filterRow("Projects").getByRole("button", { name: "alpha" }));
    await expect.element(screen.getByText("Laptop thread").first()).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Clear", exact: true }));
    await expect.element(screen.getByText("Desk thread").first()).toBeVisible();
    expect(useUiStateStore.getState().sidebarEnvironmentScopeIds).toEqual([]);
    expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([]);
  });

  it("filters by where a thread runs, and leaves a place out", async () => {
    using stack = new DisposableStack();
    computerFixture(stack);
    stack.defer(() => localStorage.removeItem("weave:sidebar:hidden-filter"));
    await using screen = await render(sidebar());
    await openFilter(screen);
    const here = filterRow("Computers").getByRole("button", { name: "This computer" });
    await userEvent.click(here);
    await expect.element(screen.getByText("Desk thread")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Laptop thread").first()).toBeVisible();
    await userEvent.click(here, { modifiers: ["ControlOrMeta"] });
    await expect.element(screen.getByText("Desk thread").first()).toBeVisible();
    await expect.element(screen.getByText("Laptop thread")).not.toBeInTheDocument();
  });

  it("filters by the only label there is", async () => {
    using stack = new DisposableStack();
    computerFixture(stack, { laptopTags: ["urgent"] });
    stack.defer(() => localStorage.removeItem("weave:sidebar:label-filter"));
    await using screen = await render(sidebar());
    await openFilter(screen);
    await userEvent.click(filterRow("Labels").getByRole("button", { name: "urgent" }));
    await expect.element(screen.getByText("Desk thread")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Laptop thread").first()).toBeVisible();
  });

  it("says that the filter hides a thread that needs you, and shows it", async () => {
    using stack = new DisposableStack();
    computerFixture(stack, { chosen: [laptop], deskNeedsYou: true });
    await using screen = await render(sidebar());
    await expect.element(screen.getByText("Laptop thread").first()).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "1 hidden thread needs you" }));
    await expect.element(screen.getByText("Desk thread").first()).toBeVisible();
    await expect.element(screen.getByText("1 hidden thread needs you")).not.toBeInTheDocument();
  });

  it("goes to the listed parent of a hidden helper that needs you, also from a search", async () => {
    using stack = new DisposableStack();
    computerFixture(stack, { chosen: [desk], deskNeedsYou: true, deskHelps: true });
    await using screen = await render(sidebar());
    await userEvent.fill(screen.getByRole("combobox", { name: "Search threads" }), "zzz");
    await expect.element(screen.getByText("No threads found")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "1 hidden thread needs you" }));
    await expect.element(screen.getByText("Laptop thread").first()).toBeVisible();
  });

  it("keeps remote agents shown to go to one that needs you", async () => {
    using stack = new DisposableStack();
    localStorage.setItem("weave:sidebar:remote-subagents", JSON.stringify("show"));
    stack.defer(() => localStorage.removeItem("weave:sidebar:remote-subagents"));
    computerFixture(stack, { chosen: [laptop], deskNeedsYou: true, deskHelps: true });
    await using screen = await render(sidebar());
    await userEvent.click(screen.getByRole("button", { name: "1 hidden thread needs you" }));
    await expect.element(screen.getByText("Desk thread").first()).toBeVisible();
  });

  it("lets go of a saved filter by a project with no threads", async () => {
    using stack = new DisposableStack();
    const settings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(settings));
    computerFixture(stack, { noDeskThread: true });
    await using screen = await render(sidebar());
    await openFilter(screen);
    await userEvent.click(filterRow("Projects").getByRole("button", { name: "beta" }));
    await userEvent.click(page.getByRole("button", { name: "Save filter" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Name of the filter" }), "Beta");
    await userEvent.keyboard("{Enter}");
    // The panel covers the button in a window this narrow.
    (screen.getByRole("button", { name: "Show all projects" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await openFilter(screen);
    await userEvent.click(filterRow("Projects").getByRole("button", { name: "alpha" }));
    await expect.element(page.getByRole("button", { name: "Save filter" })).toBeVisible();
  });

  it("lets go of a saved filter cleared from the empty list", async () => {
    using stack = new DisposableStack();
    const settings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(settings));
    computerFixture(stack, { chosen: [laptop] });
    await using screen = await render(sidebar());
    await openFilter(screen);
    await userEvent.click(filterRow("Projects").getByRole("button", { name: "beta" }));
    await userEvent.click(page.getByRole("button", { name: "Save filter" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Name of the filter" }), "Nothing");
    await userEvent.keyboard("{Enter}");
    // The panel covers the button in a window this narrow.
    (screen.getByRole("button", { name: "Clear filters" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await openFilter(screen);
    await userEvent.click(filterRow("Projects").getByRole("button", { name: "alpha" }));
    await expect.element(page.getByRole("button", { name: "Save filter" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Nothing", exact: true }))
      .toHaveAttribute("aria-pressed", "false");
  });

  it("goes back to a saved filter and leaves how the list looks alone", async () => {
    using stack = new DisposableStack();
    computerFixture(stack, { chosen: [desk] });
    await using screen = await render(sidebar());
    await openFilter(screen);
    await userEvent.click(page.getByRole("button", { name: "Save filter" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Name of the filter" }), "Desk only");
    await userEvent.keyboard("{Enter}");
    await userEvent.click(page.getByRole("button", { name: "Clear", exact: true }));
    await expect.element(screen.getByText("Laptop thread").first()).toBeVisible();

    updateSidebarSetting("sidebarList", () => ({ ...DEFAULT_SIDEBAR_LIST, density: "detailed" }));
    await userEvent.click(page.getByRole("button", { name: "Desk only", exact: true }));
    await expect.element(screen.getByText("Laptop thread")).not.toBeInTheDocument();
    expect(useUiStateStore.getState().sidebarEnvironmentScopeIds).toEqual([desk]);
    expect(getClientSettings().sidebarList?.density).toBe("detailed");
  });

  describe("the panels beside the list", () => {
    const panels = [
      { panel: "Filter threads", button: /^Filter threads/, noun: "thread filters" },
      {
        panel: "Thread list options",
        button: /^Thread list options/,
        noun: "thread list options",
      },
    ] as const;
    const dialog = (name: string) => page.getByRole("dialog", { name });

    async function tap(element: Element) {
      const { left, top, width, height } = element.getBoundingClientRect();
      const frame = window.frameElement?.getBoundingClientRect();
      const x = left + width / 2 + (frame?.left ?? 0);
      const y = top + height / 2 + (frame?.top ?? 0);
      await cdp().send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await cdp().send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }

    async function panelFixture(stack: AsyncDisposableStack) {
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const settings = getClientSettings();
      stack.defer(() => page.viewport(viewport.width, viewport.height));
      stack.defer(() => __setClientSettingsForTests(settings));
      stack.defer(() => localStorage.removeItem("weave:sidebar:filters-pinned"));
      stack.defer(() => localStorage.removeItem("weave:sidebar:options-pinned"));
      // Wide enough for the list to stay in view beside the panels.
      await page.viewport(1280, 800);
      computerFixture(stack.use(new DisposableStack()));
    }

    it.each(panels)("closes $panel on a click outside, which still does its work", async (row) => {
      await using stack = new AsyncDisposableStack();
      await panelFixture(stack);
      await using screen = await render(sidebar());
      await userEvent.click(screen.getByRole("button", { name: row.button }));
      await expect.element(dialog(row.panel)).toBeVisible();
      const search = screen.getByRole("combobox", { name: "Search threads" });
      await userEvent.click(search);
      await expect.element(dialog(row.panel)).not.toBeInTheDocument();
      await expect.element(search).toHaveFocus();

      await userEvent.click(screen.getByRole("button", { name: row.button }));
      await expect.element(dialog(row.panel)).toBeVisible();
      await tap(search.element());
      await expect.element(dialog(row.panel)).not.toBeInTheDocument();
      await expect.element(search).toHaveFocus();
    });

    it.each(panels)("keeps a pinned $panel open until it is closed itself", async (row) => {
      await using stack = new AsyncDisposableStack();
      await panelFixture(stack);
      const pin = page.getByRole("button", { name: `Pin ${row.noun}` });
      const unpin = page.getByRole("button", { name: `Unpin ${row.noun}` });
      const outside = page.getByRole("combobox", { name: "Search threads" });
      const button = page.getByRole("button", { name: row.button });
      {
        await using _screen = await render(sidebar());
        await userEvent.click(button);
        await userEvent.click(pin);
        await expect.element(unpin).toHaveAttribute("aria-pressed", "true");
      }

      // Mounting again reads what the device kept, as a reload does.
      await using _screen = await render(sidebar());
      await expect.element(button).toBeVisible();
      await expect.element(dialog(row.panel)).not.toBeInTheDocument();
      const closers = [
        () => userEvent.keyboard("{Escape}"),
        () => userEvent.click(page.getByRole("button", { name: `Close ${row.noun}` })),
        () => userEvent.click(button),
      ];
      for (const close of closers) {
        await userEvent.click(button);
        await userEvent.click(outside);
        await expect.element(outside).toHaveFocus();
        await expect.element(unpin).toBeVisible();
        await userEvent.click(dialog(row.panel).getByRole("heading").first());
        await close();
        await expect.element(dialog(row.panel)).not.toBeInTheDocument();
      }

      // Each panel has a pin of its own.
      const other = panels.find(({ panel }) => panel !== row.panel)!;
      await userEvent.click(page.getByRole("button", { name: other.button }));
      await expect.element(page.getByRole("button", { name: `Pin ${other.noun}` })).toBeVisible();
    });

    it("counts its menu, its full list and a drag out of them as inside", async () => {
      await using stack = new AsyncDisposableStack();
      await panelFixture(stack);
      await using screen = await render(sidebar());
      const outside = screen.getByRole("heading", { name: "Threads" });
      const options = dialog("Thread list options");
      await userEvent.click(screen.getByRole("button", { name: "Thread list options" }));
      await userEvent.click(options.getByRole("button", { name: "More" }));
      await userEvent.click(page.getByRole("menuitemradio", { name: "Project" }));
      await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
      await userEvent.dragAndDrop(options.getByRole("heading", { name: "Details" }), outside);
      await expect.element(options).toBeVisible();

      const filters = dialog("Filter threads");
      await openFilter(screen);
      await expect.element(options).not.toBeInTheDocument();
      await userEvent.click(filterRow("Computers").getByRole("combobox"));
      await userEvent.click(page.getByRole("option", { name: /^WSL/ }));
      const search = page.getByRole("combobox", { name: "Search computers" });
      await expect.element(search).toBeVisible();
      // The open list reaches over the middle of the heading.
      await userEvent.dragAndDrop(search, outside, { targetPosition: { x: 4, y: 4 } });
      await expect.element(filters).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(search).not.toBeInTheDocument();
      await expect.element(filters).toBeVisible();
    });

    it.each(["its search", "its button", "a pill beside it", "nothing"])(
      "closes only the open list on Escape with the focus on %s, then the panel",
      async (place) => {
        await using stack = new AsyncDisposableStack();
        await panelFixture(stack);
        await using screen = await render(sidebar());
        await openFilter(screen);
        const button = filterRow("Computers").getByRole("combobox", { name: "All computers" });
        await userEvent.click(button);
        const search = page.getByRole("combobox", { name: "Search computers" });
        await expect.element(search).toHaveFocus();
        const elsewhere = {
          "its button": button,
          "a pill beside it": filterRow("Computers").getByRole("button", { name: "Remote WSL" }),
        }[place];
        if (elsewhere) await act(() => (elsewhere.element() as HTMLElement).focus());
        else if (place === "nothing") await act(() => (search.element() as HTMLElement).blur());
        await userEvent.keyboard("{Escape}");
        await expect.element(search).not.toBeInTheDocument();
        await expect.element(dialog("Filter threads")).toBeVisible();
        await userEvent.keyboard("{Escape}");
        await expect.element(dialog("Filter threads")).not.toBeInTheDocument();
      },
    );

    it("keeps a half-typed name when a click outside closes the panel", async () => {
      await using stack = new AsyncDisposableStack();
      await panelFixture(stack);
      await using screen = await render(sidebar());
      const options = screen.getByRole("button", { name: "Thread list options" });
      const name = page.getByRole("textbox", { name: "Name of the view" });
      await userEvent.click(options);
      await userEvent.click(page.getByRole("button", { name: "Save view" }));
      await userEvent.fill(name, "Half a na");
      await userEvent.click(screen.getByRole("combobox", { name: "Search threads" }));
      await expect.element(name).not.toBeInTheDocument();
      await userEvent.click(options);
      await expect.element(name).toHaveValue("Half a na");
    });
  });

  it("shows the group projection for the chosen server while filtered", async () => {
    using stack = new DisposableStack();
    installGroupProjection(
      stack,
      { ...project("alpha"), environmentId: laptop },
      laptopThreadId,
      "Mixed",
    );
    computerFixture(stack, { chosen: [laptop] });
    await using screen = await render(
      <AppAtomRegistryProvider>{sidebar()}</AppAtomRegistryProvider>,
    );

    await expect.element(screen.getByRole("button", { name: "Mixed", exact: true })).toBeVisible();
    await expect.element(screen.getByText("Laptop thread").first()).toBeVisible();
    await expect.element(screen.getByText("Desk thread")).not.toBeInTheDocument();
  });

  it("lists the open thread from a computer left out without clearing the filter", async () => {
    using stack = new DisposableStack();
    computerFixture(stack, {
      chosen: [laptop],
      routeThreadRef: { environmentId: desk, threadId: deskThreadId },
    });
    await using screen = await render(sidebar());

    await expect.element(screen.getByText("Desk thread").first()).toBeVisible();
    expect(useUiStateStore.getState().sidebarEnvironmentScopeIds).toEqual([laptop]);
    await expect
      .element(screen.getByRole("button", { name: /^Filter threads.*computers: WSL/ }))
      .toBeInTheDocument();
  });
});

describe("sidebar thread rename", () => {
  // regression: #35151 an untouched rename wrote back the title it opened with over a newer one
  it.each(["{Enter}", "{Tab}"])(
    "ending an untouched rename with %s keeps a title that arrived while it was open",
    async (finish) => {
      const activeProject = project("active");
      const routeThreadRef: ScopedThreadRef = {
        environmentId: activeProject.environmentId,
        threadId: ThreadId.make("thread-0"),
      };
      const shellTitled = (title: string) => ({ ...threadShell(activeProject.id, 0), title });
      const updateMetadata = vi.fn().mockResolvedValue({ _tag: "Success" });
      vi.mocked(useOrchestrationCommand).mockReturnValue(updateMetadata);
      vi.mocked(readEnvironmentScope).mockReturnValue(true);
      vi.mocked(useEnvironmentScope).mockReturnValue(true);
      vi.mocked(useProjects).mockReturnValue([activeProject]);
      vi.mocked(useQuietThreadShells).mockReturnValue([shellTitled("Fix the login redirect")]);
      vi.mocked(useThreadRouteTarget).mockReturnValue({
        kind: "server",
        threadRef: routeThreadRef,
      });
      vi.mocked(useHandleNewThread).mockReturnValue({
        activeDraftThread: null,
        activeThread: null,
        defaultProjectFallbackReady: true,
        handleNewThread: vi.fn().mockResolvedValue(null),
        routeDraftId: null,
        routeThreadRef,
      });
      const tree = () => (
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      );
      await using screen = await render(tree());
      await userEvent.dblClick(screen.getByText("Fix the login redirect").first());
      const input = screen.getByRole("textbox", { name: "Thread title" });
      await expect.element(input).toHaveValue("Fix the login redirect");

      vi.mocked(useQuietThreadShells).mockReturnValue([shellTitled("Generated title")]);
      await screen.rerender(tree());
      await userEvent.keyboard(finish);

      await expect.element(input).not.toBeInTheDocument();
      expect(updateMetadata).not.toHaveBeenCalled();
    },
  );
});

it("keeps a row's details on one line and its labels on the next while its title wraps", async () => {
  const activeProject = project("active");
  const branch = "feature/late-billing-hold-close-the-mid-heartbeat-gap";
  const thread = {
    ...threadShell(activeProject.id, 0),
    title: "Late billing hold: close the mid-heartbeat gap before the next invoice run",
    branch,
    tags: ["design", "web"],
  };
  vi.mocked(useProjects).mockReturnValue([activeProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  using restore = new DisposableStack();
  const previousSettings = getClientSettings();
  restore.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarList: {
      ...DEFAULT_SIDEBAR_LIST,
      density: "detailed",
      changes: { compact: {}, detailed: { wrap: true, labels: true, branch: true } },
    },
  });
  await using screen = await render(
    <AppAtomRegistryProvider>
      <style>{appCss}</style>
      <SidebarProvider style={{ "--sidebar-width": "285px" } as React.CSSProperties}>
        <SidebarFrame collapsible="none">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarFrame>
      </SidebarProvider>
    </AppAtomRegistryProvider>,
  );
  const heightOf = (text: string) =>
    screen.getByText(text, { exact: true }).element().getBoundingClientRect().height;
  await expect.element(screen.getByText(branch, { exact: true })).toBeVisible();
  expect(heightOf(thread.title)).toBeGreaterThan(24);
  expect(heightOf(branch)).toBeLessThan(24);
  const boxOf = (text: string) =>
    screen.getByText(text, { exact: true }).element().getBoundingClientRect();
  expect(boxOf("design").top).toBeGreaterThanOrEqual(boxOf(branch).bottom);
  expect(boxOf("web").top).toBe(boxOf("design").top);
});

it.each(["computer", "project"] as const)(
  "says on a closed %s heading that a thread in it waits for the user",
  async (group) => {
    const activeProject = project("active");
    // Only the card says so; the thread's own status is quiet.
    const waiting: EnvironmentThreadShell = {
      ...threadShell(activeProject.id, 0),
      waiting: [
        {
          kind: "question",
          ref: "Q1",
          key: "Q1",
          title: "Pick a color",
          state: "open",
          since: "2026-01-01T00:00:00.000Z",
        },
      ],
    } as unknown as EnvironmentThreadShell;
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([waiting]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    using restore = new DisposableStack();
    const previousSettings = getClientSettings();
    restore.defer(() => __setClientSettingsForTests(previousSettings));
    restore.defer(() => localStorage.removeItem("weave:sidebar:group-by-collapsed"));
    const cards = waitingCardsEnvironmentIdsAtom as Atom.Writable<ReadonlyArray<EnvironmentId>>;
    appAtomRegistry.set(cards, [activeProject.environmentId]);
    restore.defer(() => appAtomRegistry.set(cards, []));
    __setClientSettingsForTests({
      ...previousSettings,
      sidebarList: { ...DEFAULT_SIDEBAR_LIST, group },
    });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      </AppAtomRegistryProvider>,
    );
    const row = screen.getByRole("button", { name: /^Thread 0/ });
    await expect.element(row).toBeVisible();
    const heading = screen.container.querySelector("li[data-sidebar-group-header] > button")!;
    expect(heading.textContent).not.toContain("needs you");
    await act(() => (heading as HTMLElement).click());
    await expect.element(row).not.toBeInTheDocument();
    expect(heading.textContent).toContain("needs you");
    // The strip that counts needs out of view reads this mark.
    expect(heading.parentElement!.dataset.sidebarNeeds).toContain("thread-0");
    await act(() => (heading as HTMLElement).click());
  },
);

describe("the open thread in a shelf", () => {
  const activeProject = project("active");
  const parked = (state: "settled" | "snoozed", index: number) =>
    makeThreadFixture({
      environmentId: activeProject.environmentId,
      projectId: activeProject.id,
      id: ThreadId.make(`${state}-${index}`),
      title: `Parked ${state} ${index}`,
      ...(state === "settled"
        ? { settledOverride: "settled", settledAt: "2026-01-01T00:00:00.000Z" }
        : { snoozedAt: "2026-01-01T00:00:00.000Z", snoozedUntil: "2999-01-01T00:00:00.000Z" }),
    });

  it.each(["settled", "snoozed"] as const)(
    "stays visible while %s is closed, and past its first page",
    async (state) => {
      const threads = Array.from({ length: 40 }, (_, index) => parked(state, index));
      const open = threads[39]!;
      vi.mocked(useProjects).mockReturnValue([activeProject]);
      vi.mocked(useQuietThreadShells).mockReturnValue(threads);
      vi.mocked(useThreadRouteTarget).mockReturnValue({
        kind: "server",
        threadRef: { environmentId: activeProject.environmentId, threadId: open.id },
      });
      vi.mocked(useServerConfigs).mockReturnValue(
        new Map([
          [
            activeProject.environmentId,
            {
              scratchWorkspaceRoot: null,
              shellThreadFamilies: false,
            } as unknown as EnvironmentServerConfig,
          ],
        ]),
      );
      await using screen = await render(
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>,
      );
      const rows = () =>
        [...screen.container.querySelectorAll("[data-thread-item]")].map((row) =>
          row.getAttribute("data-thread-item"),
        );
      const shelf = screen.container.querySelector<HTMLElement>(
        `[data-sidebar-row="shelf:${state}"]`,
      )!;
      if (shelf.getAttribute("aria-expanded") === "true") await act(() => shelf.click());
      expect(rows()).toEqual([expect.stringContaining(open.id)]);
      await act(() => shelf.click());
      expect(rows().length).toBeGreaterThan(1);
      expect(rows()).toContainEqual(expect.stringContaining(open.id));
      await act(() => shelf.click());
    },
  );
});

describe("sidebar settled pagination", () => {
  it("keeps the viewport in place when showing more settled threads", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const focusController = createWorkspaceFocusController(document);
    stack.defer(() => focusController.dispose());
    let loading = false;
    const originalShelf = vi.mocked(shelfHooks.useOlderSettledShelf).getMockImplementation()!;
    using _shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => ({
      ...originalShelf(input),
      loading,
      retry: () => {
        loading = true;
      },
    }));
    const activeProject = project("active");
    const threads = Array.from({ length: 70 }, (_, index) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(`settled-${index}`),
        title: `Settled thread ${index}`,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    threads.unshift(threadShell(activeProject.id, 100));
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({
      kind: "server",
      threadRef: { environmentId: activeProject.environmentId, threadId: threads[0]!.id },
    });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: { environmentId: activeProject.environmentId, threadId: threads[0]!.id },
    });
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          {
            scratchWorkspaceRoot: null,
            shellThreadFamilies: false,
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    await using screen = await render(
      <SidebarProvider
        {...workspaceAreaProps("sidebar", 0, "Threads")}
        style={{ height: 400, minHeight: 400 }}
      >
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const more = screen.getByRole("button", { name: "Show 25 more", exact: true });
    await expect.element(more).toBeInTheDocument();
    const moreButton = more.element() as HTMLButtonElement;
    const viewport = moreButton.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    viewport.style.height = "300px";
    viewport.style.maxHeight = "300px";
    moreButton.scrollIntoView({ block: "nearest" });
    const before = viewport.scrollTop;
    expect(before).toBeGreaterThan(0);
    moreButton.focus({ preventScroll: true });
    await act(() => moreButton.click());
    await expect
      .element(screen.getByRole("button", { name: "Loading", exact: true }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Loading", exact: true }))
      .toHaveFocus();
    expect(viewport.scrollTop).toBe(before);
    const loadedRows = screen.container.querySelectorAll("[data-thread-item]").length;
    await act(() => moreButton.click());
    expect(screen.container.querySelectorAll("[data-thread-item]")).toHaveLength(loadedRows);
  });
});
