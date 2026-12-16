import appCss from "../index.css?inline";
import { useSensor } from "@dnd-kit/core";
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
import { page, userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { desktopLocalConnectionId } from "../connection/desktopLocal";
import { openCommandPalette } from "../commandPaletteBus";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import * as scratchProject from "../hooks/useScratchProject";
import { useNowMinute } from "../hooks/useNowMinute";
import {
  __setClientSettingsForTests,
  getClientSettings,
  updateClientSettings,
} from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { AppAtomRegistryProvider, appAtomRegistry } from "../rpc/atomRegistry";
import { useProjects, useServerConfigs, useQuietThreadShells } from "../state/entities";
import {
  useCatalogEnvironmentIds,
  useEnvironmentMachines,
  useEnvironments,
} from "../state/environments";
import { useUiStateStore } from "../uiStateStore";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { THREAD_JUMP_HINT_SHOW_DELAY_MS } from "./Sidebar.logic";
import { THREAD_SIDEBAR_MIN_WIDTH } from "./threadSidebarWidth";
import { useThreadRunningTerminalIds } from "../state/terminalSessions";
import { SortableThreadRow } from "./sidebar/SidebarThreadRow";
import { groupProjectionsAtom } from "../state/groups";
import { waitingCardsEnvironmentIdsAtom } from "../state/threadQuestions";
import { useThreadHasUnsentDraft } from "../composerDraftStore";
import { SidebarRowSettings } from "./settings/SidebarRowSettings";
import { Sidebar as SidebarFrame, SidebarProvider } from "./ui/sidebar";

vi.mock(import("../state/olderSettledShelf"), async (original) => {
  const actual = await original();
  return { ...actual, useOlderSettledShelf: vi.fn(actual.useOlderSettledShelf) };
});
vi.mock(import("../state/groups"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    groupProjectionsAtom: Atom.make(new Map<EnvironmentId, GroupProjection>()),
  };
});
vi.mock("../state/entities", { spy: true });
vi.mock("../state/terminalSessions", { spy: true });
vi.mock("../state/environments", { spy: true });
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
  const atom = groupProjectionsAtom as ReturnType<
    typeof import("effect/reactivity").Atom.make<Map<EnvironmentId, GroupProjection>>
  >;
  stack.defer(appAtomRegistry.mount(atom));
  const presentationKey = "weave:sidebar:group-presentation:v1";
  const previous = localStorage.getItem(presentationKey);
  stack.defer(() => {
    if (previous === null) localStorage.removeItem(presentationKey);
    else localStorage.setItem(presentationKey, previous);
  });
  localStorage.removeItem(presentationKey);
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
      mode: "boring",
      current: false,
      button: "New thread in idle",
      tooltip: "New thread in idle",
      opens: "default place",
    },
    {
      mode: "boring",
      current: true,
      button: "New thread in active",
      tooltip: "New thread in active",
      opens: "current project",
    },
    {
      mode: "boring",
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
      boringSidebarEnabled: scenario.mode === "boring",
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

it("lets the View menu hide and restore the thread icon", async () => {
  const activeProject = project("active");
  vi.mocked(useProjects).mockReturnValue([activeProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue([threadShell(activeProject.id, 0)]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);

  const previousSettings = getClientSettings();
  using settings = new DisposableStack();
  settings.defer(() => __setClientSettingsForTests(previousSettings));
  const groupByKey = "weave:sidebar:group-by";
  const previousGroupBy = localStorage.getItem(groupByKey);
  settings.defer(() => {
    if (previousGroupBy === null) localStorage.removeItem(groupByKey);
    else localStorage.setItem(groupByKey, previousGroupBy);
  });
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
  const row = screen.getByRole("button", { name: /^Thread 0/ }).element();
  const icon = () => row.querySelector("svg[role=img]");
  expect(icon()).not.toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /^View:/ }));
  const showIcon = screen.getByRole("menuitemcheckbox", { name: "Thread icon" });
  await expect.element(showIcon).toHaveAttribute("aria-checked", "true");
  await userEvent.click(showIcon);
  await expect.element(showIcon).toHaveAttribute("aria-checked", "false");
  await vi.waitFor(() => expect(icon()).toBeNull());

  await userEvent.click(showIcon);
  await expect.element(showIcon).toHaveAttribute("aria-checked", "true");
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(icon()).not.toBeNull());
  await userEvent.click(screen.getByRole("button", { name: /^View:/ }));
  await userEvent.click(screen.getByRole("menuitemradio", { name: "Project", exact: true }));
  await userEvent.click(screen.getByRole("button", { name: /^View: grouped by project/ }));
  await expect.element(showIcon).toHaveAttribute("aria-checked", "true");
  await expect.element(screen.getByRole("menuitemcheckbox", { name: "Dense rows" })).toBeDisabled();
  await expect
    .element(screen.getByRole("menuitemcheckbox", { name: "Ungrouped header" }))
    .toBeDisabled();
});

it("keeps each group disclosure before its name when toggled", async () => {
  const activeProject = project("active");
  const thread = threadShell(activeProject.id, 0);
  vi.mocked(useProjects).mockReturnValue([activeProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);

  using storage = new DisposableStack();
  installGroupProjection(storage, activeProject, thread.id, "Planning");
  const key = "weave:sidebar:group-by";
  const previous = localStorage.getItem(key);
  storage.defer(() => {
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  });
  localStorage.setItem(key, JSON.stringify("named"));

  await using screen = await render(
    <AppAtomRegistryProvider>
      <style>{appCss}</style>
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    </AppAtomRegistryProvider>,
  );
  for (const [name, grouping] of [
    ["Planning", null],
    ["active", "Project"],
    ["Unlabeled", "Label"],
  ] as const) {
    if (grouping !== null) {
      await userEvent.click(screen.getByRole("button", { name: /^View:/ }));
      await userEvent.click(screen.getByRole("menuitemradio", { name: grouping, exact: true }));
    }
    const toggle = screen.getByRole("button", { name: new RegExp(`^${name}(?: [0-9]+)?$`, "i") });
    await expect.element(toggle).toBeVisible();
    const button = toggle.element();
    const disclosureCenter = () => {
      const icon = button.querySelector("svg.lucide-chevron-down")!.getBoundingClientRect();
      return icon.left + icon.width / 2 - button.getBoundingClientRect().left;
    };
    const nameLeft = () =>
      toggle.getByText(name, { exact: true }).element().getBoundingClientRect().left -
      button.getBoundingClientRect().left;
    const initialCenter = disclosureCenter();
    expect(initialCenter).toBeLessThan(nameLeft());
    const expanded = button.getAttribute("aria-expanded");
    (button as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(toggle)
      .toHaveAttribute("aria-expanded", expanded === "true" ? "false" : "true");
    expect(disclosureCenter()).toBeCloseTo(initialCenter, 0);
    expect(disclosureCenter()).toBeLessThan(nameLeft());
  }
});

it("shows mutually exclusive row display options in the View menu", async () => {
  const activeProject = project("active");
  vi.mocked(useProjects).mockReturnValue([activeProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue([threadShell(activeProject.id, 0)]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);

  using storage = new DisposableStack();
  const previousSettings = getClientSettings();
  storage.defer(() => __setClientSettingsForTests(previousSettings));
  for (const key of [
    "weave:client-settings:v1",
    "weave:sidebar:group-by",
    "weave:sidebar:dense-rows",
  ]) {
    const previous = localStorage.getItem(key);
    storage.defer(() => {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    });
    localStorage.removeItem(key);
  }
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

  await using screen = await render(
    <>
      <style>{appCss}</style>
      <SidebarRowSettings />
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    </>,
  );
  await userEvent.click(screen.getByRole("button", { name: /^View:/ }));
  const wrap = screen.getByRole("menuitemcheckbox", { name: "Wrap thread titles" });
  const dense = screen.getByRole("menuitemcheckbox", { name: "Dense rows" });
  await userEvent.click(dense);
  await expect.element(dense).toHaveAttribute("aria-checked", "true");
  await userEvent.click(wrap);
  expect(wrap.element()).toHaveAttribute("aria-checked", "true");
  expect(dense.element()).toHaveAttribute("aria-checked", "false");
  await userEvent.click(dense);
  expect(dense.element()).toHaveAttribute("aria-checked", "true");
  expect(wrap.element()).toHaveAttribute("aria-checked", "false");

  await userEvent.keyboard("{Escape}");
  const settingsWrap = screen.getByRole("switch", { name: "Wrap thread titles" });
  await expect.element(settingsWrap).not.toBeChecked();
  await userEvent.click(settingsWrap);
  await expect.element(settingsWrap).toBeChecked();
  const settingsDense = screen.getByRole("switch", { name: "Dense rows" });
  await expect.element(settingsDense).not.toBeChecked();
  await userEvent.click(settingsDense);
  await expect.element(settingsDense).toBeChecked();
  await expect.element(settingsWrap).not.toBeChecked();
  await userEvent.click(settingsWrap);
  await expect.element(settingsDense).not.toBeChecked();
  await userEvent.click(screen.getByRole("button", { name: /^View:/ }));
  await expect.element(wrap).toHaveAttribute("aria-checked", "true");
  await expect.element(dense).toHaveAttribute("aria-checked", "false");

  await userEvent.click(screen.getByRole("menuitemradio", { name: "Project", exact: true }));
  await userEvent.click(screen.getByRole("button", { name: /^View: grouped by project/ }));
  await expect.element(dense).toHaveAttribute("aria-checked", "false");
  await userEvent.keyboard("{Escape}");
  await expect.element(settingsDense).toBeDisabled();
  await expect.element(screen.getByText("Project folders use standard rows.")).toBeVisible();
});

it("keeps thread titles readable across grouping, display, and shelf combinations", async () => {
  const activeProject = project("Project with a long workspace name");
  const longTitle =
    "Review the project layout and verify that the sidebar title wraps across ordinary words";
  const threads = [
    { ...threadShell(activeProject.id, 0), title: `Active: ${longTitle}` },
    {
      ...threadShell(activeProject.id, 1),
      title: `Snoozed: ${longTitle}`,
      snoozedUntil: "2099-01-01T00:00:00.000Z",
      snoozedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      ...threadShell(activeProject.id, 2),
      title: `Settled: ${longTitle}`,
      settledOverride: "settled" as const,
      settledAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  vi.mocked(useProjects).mockReturnValue([activeProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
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

  using restore = new DisposableStack();
  installGroupProjection(restore, activeProject, threads[0]!.id, "Matrix planning");
  const previousSettings = getClientSettings();
  restore.defer(() => __setClientSettingsForTests(previousSettings));
  for (const [key, value] of [
    ["weave:client-settings:v1", DEFAULT_CLIENT_SETTINGS],
    ["weave:sidebar:group-by", "none"],
    ["weave:sidebar:snoozed-expanded", true],
    ["weave:sidebar:settled-expanded", true],
  ] as const) {
    const previous = localStorage.getItem(key);
    restore.defer(() => {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    });
    localStorage.setItem(key, JSON.stringify(value));
  }
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

  await using screen = await render(
    <AppAtomRegistryProvider>
      <style>{appCss}</style>
      <SidebarProvider
        style={{ height: 700, minHeight: 700, "--sidebar-width": "300px" } as React.CSSProperties}
      >
        <SidebarFrame collapsible="none">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarFrame>
      </SidebarProvider>
    </AppAtomRegistryProvider>,
  );

  const view = screen.getByRole("button", { name: /^View:/ });
  const dense = screen.getByRole("menuitemcheckbox", { name: "Dense rows" });
  for (const grouping of ["Ungrouped", "Named groups", "Project"]) {
    if (grouping !== "Ungrouped") {
      await view.click();
      await screen.getByRole("menuitemradio", { name: grouping, exact: true }).click();
    }
    if (grouping === "Named groups") {
      await expect
        .element(screen.getByRole("button", { name: /^Matrix planning(?: \d+)?$/ }))
        .toBeVisible();
    }
    if (grouping === "Project") {
      const folder = screen.getByRole("button", { name: /^Project with a long workspace name/ });
      if (folder.element().getAttribute("aria-expanded") === "false") {
        await act(() => (folder.element() as HTMLElement).click());
      }
      await view.click();
      await expect.element(dense).toBeDisabled();
      await userEvent.keyboard("{Escape}");
    }
    for (const display of ["standard", "wrap", "dense"]) {
      await act(() =>
        updateClientSettings({
          sidebarThreadTitleWrap: display === "wrap",
          sidebarThreadDenseRows: display === "dense",
        }),
      );
      for (const [index, thread] of threads.entries()) {
        const cell = `${grouping} / ${display} / ${thread.title.split(":")[0]}`;
        const title = screen.getByText(thread.title, { exact: true });
        const liveTitle = () =>
          title.elements().find((element) => element.closest("[data-sidebar-row]"))!;
        await vi.waitFor(() =>
          expect(getComputedStyle(liveTitle()).whiteSpace).toBe(
            display === "wrap" ? "normal" : "nowrap",
          ),
        );
        const node = liveTitle();
        const row = node.closest("[data-sidebar-row]")!;
        expect.soft(node, cell).toBeVisible();
        expect
          .soft(node.getBoundingClientRect().width, cell)
          .toBeGreaterThanOrEqual(index === 0 ? 120 : 100);
        expect.soft(row.getBoundingClientRect().height, cell).toBeLessThan(140);
        if (grouping === "Project" && display === "dense") {
          expect.soft(row, cell).toHaveAttribute("data-testid", "sidebar-row-card");
        }
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = new Set(Array.from(range.getClientRects(), (rect) => rect.top));
        if (display === "wrap") {
          expect.soft(lines.size, cell).toBeGreaterThan(1);
          for (const word of thread.title.matchAll(/\S+/g)) {
            range.setStart(node.firstChild!, word.index);
            range.setEnd(node.firstChild!, word.index + word[0].length);
            const fragments = Array.from(range.getClientRects());
            const wordWidth = fragments.reduce((width, rect) => width + rect.width, 0);
            if (wordWidth <= node.clientWidth) {
              expect
                .soft(new Set(fragments.map((rect) => rect.top)).size, `${cell}: ${word[0]}`)
                .toBe(1);
            }
          }
        } else {
          expect.soft(lines.size, cell).toBe(1);
        }
      }
    }
  }
});

it("fits dense rows and the search field inside the narrowest sidebar", async () => {
  const activeProject = project("Project with a long workspace name");
  // Dense rows put a status where the time goes; Input is the widest a row commonly shows.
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
  const previousGroupBy = localStorage.getItem("weave:sidebar:group-by");
  restore.defer(() => {
    if (previousGroupBy === null) localStorage.removeItem("weave:sidebar:group-by");
    else localStorage.setItem("weave:sidebar:group-by", previousGroupBy);
  });
  localStorage.setItem("weave:sidebar:group-by", JSON.stringify("none"));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarThreadDenseRows: true });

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
  await expect.element(screen.getByText("Input", { exact: true })).toBeInTheDocument();
  for (const thread of threads) {
    const row = screen
      .getByText(thread.title, { exact: true })
      .element()
      .closest<HTMLElement>("[data-sidebar-row]")!;
    expect.soft(row, thread.title).toHaveAttribute("data-testid", "sidebar-row-folder");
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
});

it("keeps the project label readable beside a draft and mixed collaboration icons", async () => {
  const activeProject = project("design-demo-workspace");
  const thread = {
    ...threadShell(activeProject.id, 0),
    title: "Design choices demo",
    waitingCounts: { question: 2, task: 1, answer: 1 },
    recordDraftCount: 3,
  };
  vi.mocked(useProjects).mockReturnValue([activeProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  using _draft = vi.mocked(useThreadHasUnsentDraft).mockReturnValue(true);
  using restore = new DisposableStack();
  const waitingCards = waitingCardsEnvironmentIdsAtom as ReturnType<
    typeof import("effect/reactivity").Atom.make<ReadonlyArray<EnvironmentId>>
  >;
  restore.defer(appAtomRegistry.mount(waitingCards));
  appAtomRegistry.set(waitingCards, [EnvironmentId.make("local")]);
  restore.defer(() => appAtomRegistry.set(waitingCards, []));
  const previousGroupBy = localStorage.getItem("weave:sidebar:group-by");
  restore.defer(() => {
    if (previousGroupBy === null) localStorage.removeItem("weave:sidebar:group-by");
    else localStorage.setItem("weave:sidebar:group-by", previousGroupBy);
  });
  localStorage.setItem("weave:sidebar:group-by", JSON.stringify("none"));

  await using screen = await render(
    <AppAtomRegistryProvider>
      <style>{appCss}</style>
      <SidebarProvider
        style={{ height: 700, minHeight: 700, "--sidebar-width": "256px" } as React.CSSProperties}
      >
        <SidebarFrame collapsible="none">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarFrame>
      </SidebarProvider>
    </AppAtomRegistryProvider>,
  );
  await expect.element(screen.getByText("Decision", { exact: true })).not.toBeInTheDocument();
  await expect.element(screen.getByLabelText("Unsent draft")).toBeInTheDocument();
  const row = screen.getByTestId("sidebar-row-card").element();
  for (const name of ["Open Questions (2)", "Open Answers (1)", "Open Tasks (1)"]) {
    await expect.element(screen.getByRole("button", { name })).toBeVisible();
  }
  // Record proposals stay in Instructions, with no mark on the row.
  await expect
    .element(screen.getByRole("button", { name: /^Open Decisions/ }))
    .not.toBeInTheDocument();
  // Every icon shows whole or not at all, never cut to a sliver by a clipping parent.
  for (const icon of row.querySelectorAll<SVGElement>("svg")) {
    const box = icon.getBoundingClientRect();
    if (box.width === 0) continue;
    let clip = icon.parentElement;
    while (clip && clip !== row && getComputedStyle(clip).overflow === "visible") {
      clip = clip.parentElement;
    }
    if (!clip || clip === row) continue;
    const bounds = clip.getBoundingClientRect();
    const inside =
      box.left >= bounds.left - 0.5 &&
      box.right <= bounds.right + 0.5 &&
      box.top >= bounds.top - 0.5 &&
      box.bottom <= bounds.bottom + 0.5;
    const outside =
      box.right <= bounds.left + 0.5 ||
      box.left >= bounds.right - 0.5 ||
      box.bottom <= bounds.top + 0.5 ||
      box.top >= bounds.bottom - 0.5;
    expect
      .soft(
        inside || outside,
        `${icon.getAttribute("class")} in ${clip.className}: ${JSON.stringify([box, bounds])}`,
      )
      .toBe(true);
  }
  const label = Array.from(row.querySelectorAll<HTMLElement>("span")).find(
    (element) => element.textContent === activeProject.title,
  )!;
  // Wide enough for a few characters, never a lone letter.
  expect(label.getBoundingClientRect().width).toBeGreaterThanOrEqual(40);
  const edge = row.getBoundingClientRect().right;
  for (const element of row.querySelectorAll<HTMLElement>("*")) {
    const box = element.getBoundingClientRect();
    if (box.width === 0) continue;
    expect
      .soft(box.right, `${element.tagName} ${element.className}`)
      .toBeLessThanOrEqual(edge + 0.5);
  }
});

it("lays wrapped snoozed and settled titles out in standard thread cards", async () => {
  await page.viewport(1280, 800);
  const activeProject = project("active");
  const longTitle = "A long title with enough words to wrap across several lines of the sidebar";
  const threads = [
    { ...threadShell(activeProject.id, 0), title: `Active: ${longTitle}` },
    {
      ...threadShell(activeProject.id, 1),
      title: `Snoozed: ${longTitle}`,
      snoozedUntil: "2099-01-01T00:00:00.000Z",
      snoozedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      ...threadShell(activeProject.id, 2),
      title: `Settled: ${longTitle}`,
      settledOverride: "settled" as const,
      settledAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  vi.mocked(useProjects).mockReturnValue([activeProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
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

  const previousSettings = getClientSettings();
  using settings = new DisposableStack();
  settings.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarThreadTitleWrap: true });

  await using screen = await render(
    <>
      <style>{appCss}</style>
      <SidebarProvider style={{ height: 700, minHeight: 700 }}>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    </>,
  );
  for (const shelf of ["snoozed", "settled"]) {
    const header = screen.container.querySelector<HTMLElement>(
      `[data-sidebar-row="shelf:${shelf}"]`,
    );
    expect(header?.firstElementChild).toHaveClass("lucide-chevron-down");
    if (header?.getAttribute("aria-expanded") === "false") await act(() => header.click());
  }

  for (const thread of threads) {
    const title = screen.getByText(thread.title, { exact: true });
    await expect.element(title).toBeVisible();
    const row = title.element().closest("[data-sidebar-row]");
    if (thread.title.startsWith("Snoozed:")) {
      expect(row).toHaveAttribute("data-sidebar-parent", "shelf:snoozed");
    }
    if (thread.title.startsWith("Settled:")) {
      expect(row).toHaveAttribute("data-sidebar-parent", "shelf:settled");
    }
    expect(row).toHaveAttribute("data-testid", "sidebar-row-card");
    const lines = document.createRange();
    lines.selectNodeContents(title.element());
    expect(lines.getClientRects().length).toBeGreaterThan(1);
  }
  await expect.element(screen.getByRole("button", { name: "Wake thread now" })).toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Un-settle thread" }))
    .toBeInTheDocument();
});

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
      }),
      makeThreadFixture({
        environmentId: desk,
        id: deskThreadId,
        projectId: projects[1]!.id,
        title: "Desk thread",
      }),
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
    userEvent.click(screen.getByRole("combobox", { name: /^Filter threads by project/ }));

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
    const computers = page.getByRole("group", { name: "Computers" });
    await expect.element(computers.getByText("laptop")).toBeVisible();
    await expect.element(computers.getByText("desk-pc")).toBeVisible();
    const local = computers.getByRole("button", { name: "WSL", exact: true });
    expect(local.element()).toHaveAttribute("aria-description", "On this computer");
    expect(computers.getByRole("button", { name: "Remote WSL" }).element()).toHaveAttribute(
      "aria-description",
      "On another computer",
    );
    await userEvent.click(local);

    await expect.element(screen.getByText("Desk thread")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Laptop thread").first()).toBeVisible();
    expect(useUiStateStore.getState().sidebarEnvironmentScopeIds).toEqual([laptop]);
    await expect
      .element(screen.getByRole("combobox", { name: /computers: WSL/ }))
      .toBeInTheDocument();
  });

  it("reports unknown computer locality when the browser has no desktop registration", async () => {
    using stack = new DisposableStack();
    computerFixture(stack, { desktop: false });
    await using screen = await render(sidebar());
    const row = screen.getByText("Laptop thread").first().element().closest("[data-sidebar-row]");
    expect(row).toHaveAttribute("aria-label", expect.stringContaining("Computer locality unknown"));

    await openFilter(screen);
    const computers = page.getByRole("group", { name: "Computers" });
    await expect
      .element(computers.getByRole("button", { name: "WSL", exact: true }))
      .toHaveAttribute("aria-description", "Computer locality unknown");
  });

  it("keeps a remembered choice, needs the project filter to match too, and clears on Show all", async () => {
    using stack = new DisposableStack();
    computerFixture(stack, { chosen: [laptop] });
    await using screen = await render(sidebar());
    await expect.element(screen.getByText("Laptop thread").first()).toBeVisible();
    await expect.element(screen.getByText("Desk thread")).not.toBeInTheDocument();

    // beta lives on the desk server, which the computer filter leaves out: nothing matches both.
    await openFilter(screen);
    await userEvent.click(page.getByRole("option", { name: /^beta/ }));
    await expect.element(screen.getByText("Laptop thread")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Desk thread")).not.toBeInTheDocument();
    await openFilter(screen);
    await userEvent.click(page.getByRole("option", { name: /^alpha/ }));
    await expect.element(screen.getByText("Laptop thread").first()).toBeVisible();

    await openFilter(screen);
    await userEvent.click(page.getByRole("option", { name: /^All projects/ }));
    await openFilter(screen);
    await userEvent.click(
      page.getByRole("group", { name: "Computers" }).getByRole("button", { name: "Show all" }),
    );
    await expect.element(screen.getByText("Desk thread").first()).toBeVisible();
    expect(useUiStateStore.getState().sidebarEnvironmentScopeIds).toEqual([]);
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

    await expect.element(screen.getByRole("button", { name: /^Mixed\s*1$/ })).toBeVisible();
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
      .element(screen.getByRole("combobox", { name: /computers: WSL/ }))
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
