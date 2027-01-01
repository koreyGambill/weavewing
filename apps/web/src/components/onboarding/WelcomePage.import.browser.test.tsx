import { RegistryContext } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type AgentSessionProjectCandidate,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type DesktopBridge,
  type DesktopWslState,
  type ServerConfig,
  type ServerProvider,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render, stubGlobal } from "../../../test/render";
import { page } from "vite-plus/test/browser";
import {
  createHashHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";

type SessionResult = AsyncResult.AsyncResult<AuthSessionState, Error>;
type Project = { id: ProjectId; environmentId: EnvironmentId; workspaceRoot: string };
type CreateProjectInput = {
  environmentId: EnvironmentId;
  input: { projectId: ProjectId; workspaceRoot: string };
};
const state = vi.hoisted(() => ({
  selectedEnvironment: "primary",
  addedEnvironments: null as unknown,
  sessions: new Map<string, unknown>(),
  projects: null as unknown,
  providers: null as unknown,
  config: null as unknown,
  candidates: null as unknown,
  createProject: vi.fn(),
  importThreads: vi.fn(),
  refreshProviders: vi.fn(),
  completeOnboarding: vi.fn(),
  onDone: vi.fn(),
  scan: vi.fn(),
  refreshScan: vi.fn(),
  waitForProject: vi.fn(),
  scanError: null as string | null,
  scanPending: false,
  runningTerminalIds: null as unknown,
  openTerminal: vi.fn(),
  writeTerminal: vi.fn(),
  closeTerminal: vi.fn(),
  mutateProviderInstance: vi.fn(),
}));

vi.mock(import("@weave/client-runtime/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    createEnvironmentSessionAtoms: ((runtime: never) => ({
      ...actual.createEnvironmentSessionAtoms(runtime),
      sessionStateAtom: (id: EnvironmentId) => state.sessions.get(id),
    })) as never,
  };
});
vi.mock(import("../../onboarding/firstRun"), async (original) => ({
  ...(await original()),
  completeOnboarding: state.completeOnboarding,
}));
vi.mock(import("../../state/environments"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useEnvironments: (() => ({
      environments: [
        state.selectedEnvironment,
        ...useAtomValue(state.addedEnvironments as Atom.Atom<string[]>),
      ].map((environmentId) => ({ environmentId, label: environmentId })),
    })) as never,
    usePrimaryEnvironmentId: (() => "primary") as never,
  };
});
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
      configValueAtom: (() => state.config) as never,
      refreshProviders: "refreshProviders" as never,
      mutateProviderInstance: "mutateProviderInstance" as never,
    },
  };
});
vi.mock(import("../../state/entities"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useProjects: (() => useAtomValue(state.projects as Atom.Atom<Project[]>)) as never,
    readProjects: (() => appAtomRegistry.get(state.projects as Atom.Atom<Project[]>)) as never,
    waitForProject: ((ref: unknown) => state.waitForProject(ref)) as never,
  };
});
vi.mock(import("../../state/projects"), async (original) => ({
  ...(await original()),
  projectEnvironment: { create: "createProject" } as never,
}));
vi.mock(import("../../state/agentSessions"), async (original) => ({
  ...(await original()),
  agentSessionImport: "importThreads" as never,
}));
vi.mock(import("../../onboarding/useProjectScans"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useProjectScans: (ids: readonly EnvironmentId[]) => {
      const candidates = useAtomValue(
        state.candidates as Atom.Atom<AgentSessionProjectCandidate[]>,
      );
      return ids.map((environmentId) => {
        state.scan({ environmentId });
        return {
          environmentId,
          data: (state.scanPending ? null : { candidates, truncated: false }) as never,
          isPending: state.scanPending,
          error: state.scanError,
          refresh: state.refreshScan,
        };
      });
    },
  };
});
vi.mock(import("../../state/terminal"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    terminalEnvironment: {
      ...actual.terminalEnvironment,
      open: "openTerminal",
      write: "writeTerminal",
      close: "closeTerminal",
    } as never,
  };
});
vi.mock(import("../../state/terminalSessions"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useThreadRunningTerminalIds: (() =>
      useAtomValue(state.runningTerminalIds as Atom.Atom<ReadonlyArray<string>>)) as never,
  };
});
vi.mock(import("../ThreadTerminalTile"), async (original) => ({
  ...(await original()),
  TerminalViewport: () => <div />,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((
    command:
      | "createProject"
      | "importThreads"
      | "refreshProviders"
      | "openTerminal"
      | "writeTerminal"
      | "closeTerminal"
      | "mutateProviderInstance",
  ) => state[command]) as never,
}));

vi.mock(import("../settings/SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    search: {},
    scope: { kind: "all" },
    groups: [],
    selectScope: () => undefined,
  })) as never,
}));

import { refreshDesktopWslState } from "../../state/desktopWslState";
import { ProjectsSettings } from "../settings/ProjectsSettings";
import { welcomeImportSelectionKey } from "../../onboarding/welcomeState";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { toastManager } from "../ui/toast";
import { WelcomePage } from "./WelcomePage";

const primaryId = EnvironmentId.make("primary");
const remoteId = EnvironmentId.make("remote");
const wslId = EnvironmentId.make("wsl");
const readyClaude: ServerProvider = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};
const permissionMessage = "This connection cannot import projects or thread history.";

function session(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    scopes: [AuthOrchestrationReadScope, ...scopes],
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "weave_session",
    },
  };
}

function sessionAtom(environmentId: EnvironmentId) {
  return state.sessions.get(environmentId) as Atom.Writable<SessionResult>;
}

function projectsAtom() {
  return state.projects as Atom.Writable<ReadonlyArray<Project>>;
}

function candidatesAtom() {
  return state.candidates as Atom.Writable<ReadonlyArray<AgentSessionProjectCandidate>>;
}

function setGrant(environmentId: EnvironmentId, allowed: boolean) {
  appAtomRegistry.set(
    sessionAtom(environmentId),
    AsyncResult.success(session(allowed ? [AuthOrchestrationOperateScope] : [])),
  );
}

// Default selection only picks recently active projects, so pin "now".
const NOW = Date.parse("2026-01-01T00:00:00.000Z");

function candidate(
  path: string,
  overrides: Partial<AgentSessionProjectCandidate> = {},
): AgentSessionProjectCandidate {
  return {
    path,
    title: path.split("/").at(-1)!,
    sources: ["codex"],
    threadCount: 10,
    lastActiveAt: new Date(NOW - 60_000).toISOString(),
    alreadyImported: false,
    ...overrides,
  };
}

function recordProject({ environmentId, input }: CreateProjectInput) {
  appAtomRegistry.set(projectsAtom(), [
    ...appAtomRegistry.get(projectsAtom()),
    { id: input.projectId, environmentId, workspaceRoot: input.workspaceRoot },
  ]);
  return AsyncResult.success(undefined);
}

// Resolves once the project reaches the mocked projects atom; the real helper's timeout is
// replaced per test with a rejection.
function waitForRecordedProject(ref: { environmentId: EnvironmentId; projectId: string }) {
  const find = () =>
    appAtomRegistry
      .get(projectsAtom())
      .find(
        (project) => project.id === ref.projectId && project.environmentId === ref.environmentId,
      );
  return new Promise<Project>((resolve) => {
    const current = find();
    if (current) return resolve(current);
    const unsubscribe = appAtomRegistry.subscribe(projectsAtom(), () => {
      const project = find();
      if (!project) return;
      unsubscribe();
      resolve(project);
    });
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function pageText() {
  return document.body.textContent ?? "";
}

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

async function click(label: string) {
  const target = button(label);
  expect(target.disabled).toBe(false);
  await act(async () => target.click());
}

async function mountWelcome() {
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(
    await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <WelcomePage environmentId={primaryId} onDone={state.onDone} />
      </RegistryContext.Provider>,
    ),
  );
  await click("Find my projects");
  stack.move();
  return screen;
}

// The mocked modules read `state`, so every test starts by replacing all of it.
// Returns the clock spy so each test can `using` it; the spy would otherwise outlive the test.
function setup() {
  const now = vi.spyOn(Date, "now").mockReturnValue(NOW);
  state.selectedEnvironment = "primary";
  state.addedEnvironments = Atom.make<string[]>([]).pipe(Atom.keepAlive);
  state.sessions.clear();
  for (const id of [primaryId, remoteId, wslId]) {
    state.sessions.set(
      id,
      Atom.make<SessionResult>(AsyncResult.success(session([AuthOrchestrationOperateScope]))).pipe(
        Atom.keepAlive,
      ),
    );
  }
  state.projects = Atom.make<ReadonlyArray<Project>>([]).pipe(Atom.keepAlive);
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([readyClaude]).pipe(Atom.keepAlive);
  state.config = Atom.make(null).pipe(Atom.keepAlive);
  state.candidates = Atom.make<ReadonlyArray<AgentSessionProjectCandidate>>([
    candidate("/projects/first"),
    candidate("/projects/second"),
  ]).pipe(Atom.keepAlive);
  state.createProject
    .mockReset()
    .mockImplementation(async (input: CreateProjectInput) => recordProject(input));
  state.importThreads
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ importedCount: 1, skippedCount: 0 }));
  state.refreshProviders.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.completeOnboarding.mockReset().mockResolvedValue(undefined);
  state.onDone.mockReset();
  state.scan.mockReset();
  state.refreshScan.mockReset();
  state.waitForProject.mockReset().mockImplementation(waitForRecordedProject);
  state.scanError = null;
  state.scanPending = false;
  state.runningTerminalIds = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);
  for (const command of [state.openTerminal, state.writeTerminal, state.closeTerminal]) {
    command.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  }
  localStorage.removeItem(welcomeImportSelectionKey(primaryId));
  return now;
}

function wslBridge(initial: Partial<DesktopWslState> = {}) {
  let current: DesktopWslState = {
    available: true,
    enabled: false,
    wslOnly: false,
    distro: null,
    distros: [{ name: "Ubuntu", isDefault: true, version: 2 }],
    preflightError: null,
    ...initial,
  };
  const bridge = {
    getClientPlatform: () => "win32",
    getLocalEnvironmentEnabled: () => true,
    getWslState: vi.fn(async () => current),
    setWslOnly: vi.fn(async (wslOnly: boolean) => (current = { ...current, wslOnly })),
    setWslDistro: vi.fn(async (distro: string | null) => (current = { ...current, distro })),
    setWslBackendEnabled: vi.fn(async (enabled: boolean) => {
      appAtomRegistry.set(state.addedEnvironments as Atom.Writable<string[]>, ["wsl"]);
      return (current = { ...current, enabled });
    }),
  };
  return bridge;
}

it.each(["web", "desktop"] as const)(
  "reopens project import from Settings with an existing %s workspace",
  async (surface) => {
    using _now = setup();
    appAtomRegistry.set(projectsAtom(), [
      {
        id: ProjectId.make("existing"),
        environmentId: primaryId,
        workspaceRoot: "/projects/first",
      },
    ]);
    function SettingsOrSetup() {
      const path = useLocation({ select: (location) => location.pathname });
      return path === "/welcome" ? (
        <WelcomePage environmentId={primaryId} onDone={state.onDone} />
      ) : (
        <ProjectsSettings />
      );
    }
    const originalUrl = window.location.href;
    const originalState = window.history.state;
    const history = surface === "desktop" ? createHashHistory() : createMemoryHistory();
    using _history = {
      [Symbol.dispose]() {
        history.destroy();
        window.history.replaceState(originalState, "", originalUrl);
      },
    };
    history.replace("/settings/projects");
    const root = createRootRoute({ component: SettingsOrSetup });
    const router = createRouter({
      history,
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/settings/projects" }),
        createRoute({ getParentRoute: () => root, path: "/welcome" }),
      ]),
    });
    await router.load();
    // This case exercises the desktop's real hash history as well as browser routing.
    await using _screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <RouterProvider router={router} />
      </RegistryContext.Provider>,
      { router: false },
    );
    await click("Import conversations and projects");
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/welcome"));
    if (surface === "desktop") expect(window.location.hash).toBe("#/welcome");
    await click("Find my projects");
    await click("Review all 2");
    await click("Select all");
    await click("Import 1 project and start");
    expect(state.createProject).toHaveBeenCalledOnce();
    expect(state.importThreads).toHaveBeenCalledTimes(2);
    expect(state.onDone).toHaveBeenCalledOnce();
  },
);

it("enables WSL alongside Windows and imports from both environments", async () => {
  using _now = setup();
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthEnvironmentMaintainScope])),
  );
  const bridge = wslBridge({
    distros: [
      { name: "Ubuntu", isDefault: true, version: 2 },
      { name: "Debian", isDefault: false, version: 2 },
    ],
  });
  const start = deferred<void>();
  const enable = bridge.setWslBackendEnabled.getMockImplementation()!;
  bridge.setWslBackendEnabled.mockImplementationOnce(async (enabled) => {
    await start.promise;
    return enable(enabled);
  });
  using _bridge = stubGlobal("desktopBridge", bridge as unknown as DesktopBridge);
  refreshDesktopWslState();
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage environmentId={primaryId} onDone={state.onDone} />
    </RegistryContext.Provider>,
  );
  await vi.waitFor(() => expect(button("Enable WSL alongside Windows").disabled).toBe(false));
  await page.getByRole("combobox", { name: "WSL distro" }).click();
  await page.getByRole("option", { name: "Debian", exact: true }).click();
  await click("Find my projects");
  await click("Enable WSL alongside Windows");
  expect(button("Import 2 projects and start").disabled).toBe(true);
  await act(async () => {
    start.resolve();
    await start.promise;
  });
  await vi.waitFor(() => expect(button("Import 4 projects and start").disabled).toBe(false));
  await click("Import 4 projects and start");
  expect(state.createProject.mock.calls.map(([call]) => call.environmentId)).toEqual([
    primaryId,
    primaryId,
    wslId,
    wslId,
  ]);
  expect(bridge.setWslOnly).toHaveBeenCalledWith(false);
  expect(bridge.setWslDistro).toHaveBeenCalledWith("Debian");
  expect(state.onDone).toHaveBeenCalledOnce();
});

it("keeps Windows setup usable after WSL enable fails and allows retry", async () => {
  using _now = setup();
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthEnvironmentMaintainScope])),
  );
  const bridge = wslBridge();
  bridge.setWslBackendEnabled.mockRejectedValueOnce(new Error("WSL could not start"));
  using _bridge = stubGlobal("desktopBridge", bridge as unknown as DesktopBridge);
  refreshDesktopWslState();
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage environmentId={primaryId} onDone={state.onDone} />
    </RegistryContext.Provider>,
  );
  await vi.waitFor(() => expect(button("Enable WSL alongside Windows").disabled).toBe(false));
  await click("Find my projects");
  await click("Enable WSL alongside Windows");
  await vi.waitFor(() => expect(pageText()).toContain("WSL could not start"));
  expect(button("Import 2 projects and start").disabled).toBe(false);
  await click("Enable WSL alongside Windows");
  await vi.waitFor(() => expect(bridge.setWslBackendEnabled).toHaveBeenCalledTimes(2));
  expect(state.scan.mock.calls.map(([call]) => call.environmentId)).toContain(wslId);
});

it.each([
  { enabled: true, wslOnly: false },
  { enabled: true, wslOnly: true },
  { enabled: false, wslOnly: true },
])("preserves existing WSL configuration: %j", async (configuration) => {
  using _now = setup();
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthEnvironmentMaintainScope])),
  );
  const bridge = wslBridge({ ...configuration, distro: "Ubuntu" });
  using _bridge = stubGlobal("desktopBridge", bridge as unknown as DesktopBridge);
  refreshDesktopWslState();
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage environmentId={primaryId} onDone={state.onDone} />
    </RegistryContext.Provider>,
  );
  await vi.waitFor(() => expect(button("Manage WSL").disabled).toBe(false));
  expect(bridge.setWslOnly).not.toHaveBeenCalled();
  expect(bridge.setWslDistro).not.toHaveBeenCalled();
  expect(bridge.setWslBackendEnabled).not.toHaveBeenCalled();
});

it("sets up a remote environment without probing WSL when local environments are off", async () => {
  using _now = setup();
  state.selectedEnvironment = "remote";
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthEnvironmentMaintainScope])),
  );
  const bridge = { ...wslBridge(), getLocalEnvironmentEnabled: () => false };
  using _bridge = stubGlobal("desktopBridge", bridge as unknown as DesktopBridge);
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage environmentId={remoteId} onDone={state.onDone} />
    </RegistryContext.Provider>,
  );
  expect(state.scan).not.toHaveBeenCalled();
  await click("Find my projects");
  expect(new Set(state.scan.mock.calls.map(([call]) => call.environmentId))).toEqual(
    new Set([remoteId]),
  );
  expect(bridge.getWslState).not.toHaveBeenCalled();
  expect(bridge.setWslBackendEnabled).not.toHaveBeenCalled();
});

it("rechecks after project creation and can retry its history without recreating the project", async () => {
  using _now = setup();
  const creation = deferred<void>();
  state.createProject.mockImplementationOnce(async (input: CreateProjectInput) => {
    await creation.promise;
    return recordProject(input);
  });
  await using _screen = await mountWelcome();
  await click("Import 2 projects and start");
  expect(state.createProject).toHaveBeenCalledOnce();
  await act(async () => {
    setGrant(primaryId, false);
    creation.resolve();
    await creation.promise;
  });
  expect(state.importThreads).not.toHaveBeenCalled();
  expect(state.createProject).toHaveBeenCalledOnce();
  expect(state.onDone).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(pageText()).toContain(permissionMessage));

  await act(async () => setGrant(primaryId, true));
  // The first project now exists, so only the second counts as new.
  await click("Import 1 project and start");
  expect(state.createProject).toHaveBeenCalledTimes(2);
  expect(state.importThreads).toHaveBeenCalledTimes(2);
  expect(state.onDone).toHaveBeenCalledOnce();
});

it("completes accepted imports when permission is revoked after the final server write", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [candidate("/projects/first")]);
  const imported = deferred<{ importedCount: number; skippedCount: number }>();
  state.importThreads.mockImplementationOnce(async () =>
    AsyncResult.success(await imported.promise),
  );
  await using _screen = await mountWelcome();
  await click("Import 1 project and start");
  await act(async () => {
    setGrant(primaryId, false);
    imported.resolve({ importedCount: 1, skippedCount: 0 });
    await imported.promise;
  });
  expect(state.createProject).toHaveBeenCalledOnce();
  expect(state.importThreads).toHaveBeenCalledOnce();
  expect(state.completeOnboarding).toHaveBeenCalledOnce();
  expect(state.onDone).toHaveBeenCalledOnce();
});

it("finishes setup without landing when the imported project never reaches the client", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [candidate("/projects/first")]);
  // The server accepts the project, but it never shows up in the client's projects.
  state.createProject.mockResolvedValue(AsyncResult.success(undefined));
  state.waitForProject.mockRejectedValue(new Error("The project did not appear."));
  state.completeOnboarding.mockRejectedValueOnce(new Error("offline"));
  await using _screen = await mountWelcome();
  using toastAdd = vi.spyOn(toastManager, "add");

  await click("Import 1 project and start");
  await vi.waitFor(() => expect(state.completeOnboarding).toHaveBeenCalledOnce());
  // A failed completion hands the step back instead of leaving it importing.
  await vi.waitFor(() => expect(button("Import 1 project and start").disabled).toBe(false));
  expect(state.onDone).not.toHaveBeenCalled();

  await click("Import 1 project and start");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.onDone).toHaveBeenCalledWith(undefined);
  // The retry skips the project it already imported, but still counts its thread.
  await vi.waitFor(() =>
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "Imported 1 thread" }),
    ),
  );
});

it("waits for a ready agent to start, and Start without an agent still finishes setup", async () => {
  using _now = setup();
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, []);
  await using _screen = await mountWelcome();
  expect(button("Import 2 projects and start").disabled).toBe(true);

  await click("Start without an agent");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).toHaveBeenCalledTimes(2);
});

it("blocks leaving the page until the imported projects have landed", async () => {
  using _now = setup();
  const creation = deferred<void>();
  state.createProject.mockImplementationOnce(async (input: CreateProjectInput) => {
    await creation.promise;
    return recordProject(input);
  });
  const landing = deferred<void>();
  state.waitForProject.mockImplementation(
    async (ref: { environmentId: EnvironmentId; projectId: string }) => {
      await landing.promise;
      return waitForRecordedProject(ref);
    },
  );
  await using screen = await mountWelcome();
  await click("Import 2 projects and start");

  // A blocked navigation never settles, so it is not awaited.
  const leave = () =>
    act(async () => {
      void screen.router?.navigate({ to: "/settings" });
    });
  await leave();
  await act(async () => {
    creation.resolve();
    await creation.promise;
  });
  await vi.waitFor(() => expect(state.waitForProject).toHaveBeenCalledOnce());
  await leave();
  expect(screen.router?.state.location.pathname).toBe("/");

  const saved = deferred<void>();
  state.completeOnboarding.mockImplementationOnce(() => saved.promise);
  await act(async () => {
    landing.resolve();
    await landing.promise;
  });
  await vi.waitFor(() => expect(state.completeOnboarding).toHaveBeenCalledOnce());
  await leave();
  expect(screen.router?.state.location.pathname).toBe("/");

  await act(async () => {
    saved.resolve();
    await saved.promise;
  });
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(screen.router?.state.location.pathname).toBe("/");
  expect(state.createProject).toHaveBeenCalledTimes(2);
});

it("gives projects a later scan finds the default, unless the main box was unchecked", async () => {
  using _now = setup();
  await using _screen = await mountWelcome();
  // Turning on another agent rescans and finds a recent project the user has not seen.
  const findProject = (path: string) =>
    act(async () =>
      appAtomRegistry.set(candidatesAtom(), [
        ...appAtomRegistry.get(candidatesAtom()),
        candidate(path),
      ]),
    );

  await click("Review all 2");
  await click("Select none");
  await findProject("/projects/third");
  await vi.waitFor(() => expect(button("Import 1 project and start").disabled).toBe(false));

  const importProjects = document.querySelector<HTMLElement>('[role="checkbox"]');
  await act(async () => importProjects?.click());
  await findProject("/projects/fourth");
  await vi.waitFor(() => expect(button("Start").disabled).toBe(false));
});

it("keeps the project choice across a visit to Settings until setup finishes", async () => {
  using _now = setup();
  {
    await using _first = await mountWelcome();
    const importProjects = document.querySelector<HTMLElement>('[role="checkbox"]');
    await act(async () => importProjects?.click());
    await vi.waitFor(() => expect(button("Start").disabled).toBe(false));
  }
  // Coming back from Settings mounts the page again.
  {
    await using _second = await mountWelcome();
    expect(button("Start").disabled).toBe(false);
    await click("Start");
    await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
    expect(state.createProject).not.toHaveBeenCalled();
  }
  await using _third = await mountWelcome();
  expect(button("Import 2 projects and start").disabled).toBe(false);
});

it("stays busy while setup saves after an import with nothing to open", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [candidate("/projects/first")]);
  state.importThreads.mockResolvedValue(AsyncResult.success({ importedCount: 0, skippedCount: 1 }));
  const saved = deferred<void>();
  state.completeOnboarding.mockImplementationOnce(() => saved.promise);
  await using _screen = await mountWelcome();

  await click("Import 1 project and start");
  await vi.waitFor(() => expect(state.completeOnboarding).toHaveBeenCalledOnce());
  expect(button("Importing…").disabled).toBe(true);
  await act(async () => {
    saved.resolve();
    await saved.promise;
  });
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).toHaveBeenCalledOnce();
});

it("leaves projects already in Weavewing out of the default import, unless the box is checked", async () => {
  using _now = setup();
  const existing = ProjectId.make("existing");
  const justAdded = ProjectId.make("just-added");
  appAtomRegistry.set(projectsAtom(), [
    { id: existing, environmentId: primaryId, workspaceRoot: "/projects/first" },
    // Added a moment ago, so the cached scan does not know it exists yet.
    { id: justAdded, environmentId: primaryId, workspaceRoot: "/projects/second" },
  ]);
  appAtomRegistry.set(candidatesAtom(), [
    candidate("/projects/first", { alreadyImported: true, projectId: existing }),
    candidate("/projects/second"),
    candidate("/projects/third"),
  ]);
  {
    await using _screen = await mountWelcome();
    await vi.waitFor(() => expect(pageText()).toContain("Import 1 project and their threads"));
  }

  // With every project already in Weavewing, checking the box still picks them.
  appAtomRegistry.set(candidatesAtom(), appAtomRegistry.get(candidatesAtom()).slice(0, 2));
  await using _screen = await mountWelcome();
  const importProjects = document.querySelector<HTMLElement>('[role="checkbox"]');
  await act(async () => importProjects?.click());
  await vi.waitFor(() => expect(pageText()).toContain("Import 2 projects and their threads"));
  expect(button("Import threads and start").disabled).toBe(false);
});

it("keeps the started projects checked when the page opens again after a quit", async () => {
  using _now = setup();
  const imported = deferred<{ importedCount: number; skippedCount: number }>();
  state.importThreads.mockImplementationOnce(async () =>
    AsyncResult.success(await imported.promise),
  );
  {
    await using _first = await mountWelcome();
    await click("Import 2 projects and start");
    await vi.waitFor(() => expect(state.importThreads).toHaveBeenCalledOnce());
  }
  // The app quit during the first project's history; it now exists in Weavewing.
  const [first] = appAtomRegistry.get(projectsAtom());
  appAtomRegistry.set(candidatesAtom(), [
    candidate("/projects/first", { alreadyImported: true, projectId: first!.id }),
    candidate("/projects/second"),
  ]);
  await using _second = await mountWelcome();
  await vi.waitFor(() => expect(pageText()).toContain("Import 2 projects and their threads"));
});

it("keeps the project controls when a later scan fails", async () => {
  using _now = setup();
  await using _screen = await mountWelcome();
  state.scanError = "The scan timed out.";
  await act(async () =>
    appAtomRegistry.set(candidatesAtom(), [...appAtomRegistry.get(candidatesAtom())]),
  );
  await vi.waitFor(() => expect(pageText()).toContain("Could not check projects again."));
  expect(button("Import 2 projects and start").disabled).toBe(false);
  expect(button("Retry").disabled).toBe(false);
});

it("keeps saved picks when Start comes before the project list loads", async () => {
  using _now = setup();
  const saved = JSON.stringify({ knownKeys: ["a"], keys: ["a"], optedOut: false });
  localStorage.setItem(welcomeImportSelectionKey(primaryId), saved);
  state.scanPending = true;
  await using _screen = await mountWelcome();

  await click("Start");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  // An import a quit cut short is still checked on the next visit.
  expect(localStorage.getItem(welcomeImportSelectionKey(primaryId))).toBe(saved);
});

it("says why a signed-in agent needs a setup whose version is broken, and keeps Start off", async () => {
  using _now = setup();
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
    {
      ...readyClaude,
      compatibilityAdvisory: {
        status: "broken",
        message: "Update Claude Code to 2.0 or later.",
        recommendedVersion: "2.0.0",
        recommendedRange: null,
      },
    },
  ]);
  await using _screen = await mountWelcome();
  await vi.waitFor(() => expect(pageText()).toContain("Update Claude Code to 2.0 or later."));
  const setUp = [...document.querySelectorAll("a")].find(
    (element) => element.textContent?.trim() === "Set up",
  );
  expect(setUp?.getAttribute("href")).toContain("/settings/providers");
  expect(button("Import 2 projects and start").disabled).toBe(true);
});

it("checks an agent again once its install command finishes in the setup terminal", async () => {
  using _now = setup();
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthTerminalOperateScope])),
  );
  appAtomRegistry.set(state.config as Atom.Writable<unknown>, {
    cwd: "/Users/dev",
    environment: { platform: { os: "darwin" } },
    keybindings: [],
    settings: {
      providerInstances: {},
      projectSettingsOverrides: {},
      withheldProviderInstances: [],
    },
  });
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
    { ...readyClaude, installed: false, status: "error", auth: { status: "unknown" } },
  ]);
  await using _screen = await mountWelcome();
  const setUp = await vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>('[aria-label^="Set up: "]');
    if (element === null) throw new Error("No agent to set up yet");
    return element;
  });
  await act(async () => setUp.click());
  await vi.waitFor(() => expect(state.writeTerminal).toHaveBeenCalledOnce());
  const { terminalId } = state.openTerminal.mock.calls[0]![0].input;
  const runningTerminalIds = state.runningTerminalIds as Atom.Writable<ReadonlyArray<string>>;
  const recheck = { environmentId: primaryId, input: { instanceId: readyClaude.instanceId } };

  await act(async () => appAtomRegistry.set(runningTerminalIds, [terminalId]));
  expect(state.refreshProviders).not.toHaveBeenCalledWith(recheck);
  // The shell stays open at its prompt after the install, so only the command exits.
  await act(async () => appAtomRegistry.set(runningTerminalIds, []));
  expect(state.refreshProviders).toHaveBeenCalledWith(recheck);
  expect(state.closeTerminal).not.toHaveBeenCalled();
});

it("keeps an import opt-out on the page when storage cannot save it", async () => {
  using _now = setup();
  await using _screen = await mountWelcome();
  using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  });
  const importProjects = document.querySelector<HTMLElement>('[role="checkbox"]');
  await act(async () => importProjects?.click());

  await click("Start");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).not.toHaveBeenCalled();
});

it("lists every agent A to Z with the same button, except one that is ready", async () => {
  using _now = setup();
  const agent = (driver: string, overrides: object): ServerProvider => ({
    ...readyClaude,
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    ...overrides,
  });
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
    agent("pi", { enabled: false, status: "disabled" }),
    agent("grok", { status: "error", auth: { status: "unauthenticated" } }),
    agent("claudeAgent", {}),
    agent("cursor", { installed: false, status: "error", auth: { status: "unknown" } }),
  ]);
  await using _screen = await mountWelcome();
  await vi.waitFor(() => expect(pageText()).toContain("Choose an agent"));
  expect(pageText()).toMatch(/Claude.*Ready.*Cursor.*Set up.*Grok.*Set up.*Pi.*Set up/s);
  expect(document.querySelectorAll('[aria-label^="Set up: "]')).toHaveLength(3);
});

it("shows that an agent is being turned on from the click until its check is back", async () => {
  using _now = setup();
  const pi = {
    ...readyClaude,
    instanceId: ProviderInstanceId.make("pi"),
    driver: ProviderDriverKind.make("pi"),
  };
  const report = (provider: ServerProvider) =>
    appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
      provider,
    ]);
  report({ ...pi, enabled: false, status: "disabled" });
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthProvidersManageScope])),
  );
  appAtomRegistry.set(state.config as Atom.Writable<unknown>, {
    cwd: "/Users/dev",
    environment: { platform: { os: "darwin" } },
    keybindings: [],
    settings: {
      providerInstances: {},
      projectSettingsOverrides: {},
      withheldProviderInstances: [],
    },
  });
  const saved = deferred<unknown>();
  const checked = deferred<unknown>();
  state.mutateProviderInstance.mockReset().mockReturnValue(saved.promise);
  await using _screen = await mountWelcome();
  state.refreshProviders.mockReturnValue(checked.promise);
  const setUp = () => document.querySelector<HTMLElement>('[aria-label="Set up: Pi"]');
  await act(async () => setUp()?.click());
  expect(setUp()).toBeNull();
  expect(pageText()).toContain("Checking…");

  await act(async () => {
    appAtomRegistry.update(state.config as Atom.Writable<ServerConfig>, (config) => ({
      ...config,
      settings: {
        ...config.settings,
        providerInstances: { [pi.instanceId]: { driver: pi.driver, enabled: true } },
      },
    }));
    saved.resolve(AsyncResult.success(undefined));
  });
  expect(setUp()).toBeNull();
  const notInstalled: ServerProvider = {
    ...pi,
    installed: false,
    status: "error",
    auth: { status: "unknown" },
  };
  // The reply is back before the list on the page has the new status.
  await act(async () => checked.resolve(AsyncResult.success({ providers: [notInstalled] })));
  expect(setUp()).toBeNull();
  await act(async () => report(notInstalled));
  expect(setUp()).not.toBeNull();
  expect(state.mutateProviderInstance).toHaveBeenCalledOnce();

  // Turned off again elsewhere, the row offers the button and doesn't claim to check.
  await act(async () => report({ ...pi, enabled: false, status: "disabled" }));
  expect(setUp()).not.toBeNull();
});

const pi: ServerProvider = {
  ...readyClaude,
  instanceId: ProviderInstanceId.make("pi"),
  driver: ProviderDriverKind.make("pi"),
};
it.each([
  ["is still off after its check", AsyncResult.success({ providers: [] }), []],
  ["could not be checked", AsyncResult.failure(Cause.fail(new Error("offline"))), []],
  ["isn't offered by this profile", AsyncResult.success({ providers: [pi] }), [pi.instanceId]],
])("offers the button again when an agent %s", async (_case, reply, withheld) => {
  using _now = setup();
  const off: ServerProvider = { ...pi, enabled: false, status: "disabled" };
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [off]);
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthProvidersManageScope])),
  );
  appAtomRegistry.set(state.config as Atom.Writable<unknown>, {
    cwd: "/Users/dev",
    environment: { platform: { os: "darwin" } },
    keybindings: [],
    settings: {
      providerInstances: {},
      projectSettingsOverrides: {},
      withheldProviderInstances: withheld,
    },
  });
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  await using _screen = await mountWelcome();
  const checked = deferred<unknown>();
  state.refreshProviders.mockReturnValue(checked.promise);
  const setUp = () => document.querySelector<HTMLElement>('[aria-label="Set up: Pi"]');
  await act(async () => setUp()?.click());
  expect(setUp()).toBeNull();
  await act(async () => checked.resolve(reply));
  expect(setUp()).not.toBeNull();
});

it.each([
  { allowed: "agentFromElsewhere", refused: "any agent" },
  { allowed: "acpRegistry", refused: "agents from outside the ACP Registry" },
])("says so when a policy for $allowed leaves no agent to list", async ({ allowed, refused }) => {
  using _now = setup();
  appAtomRegistry.set(state.config as Atom.Writable<unknown>, {
    cwd: "/Users/dev",
    environment: { platform: { os: "darwin" } },
    keybindings: [],
    settings: {
      providerInstances: {},
      projectSettingsOverrides: {},
      withheldProviderInstances: [],
    },
    managedPolicy: {
      organization: "Example Corp",
      lockedSettings: [],
      limits: { providers: { allowedDrivers: [allowed] } },
    },
  });
  await using _screen = await mountWelcome();
  await vi.waitFor(() =>
    expect(pageText()).toContain(`Example Corp's policy does not allow ${refused}.`),
  );
  expect(pageText()).not.toContain("Checking");
});

it("keeps checking when a policy says nothing about agents", async () => {
  using _now = setup();
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, []);
  appAtomRegistry.set(state.config as Atom.Writable<unknown>, {
    cwd: "/Users/dev",
    environment: { platform: { os: "darwin" } },
    keybindings: [],
    settings: {
      providerInstances: {},
      projectSettingsOverrides: {},
      withheldProviderInstances: [],
    },
    managedPolicy: { organization: "Example Corp", lockedSettings: [] },
  });
  await using _screen = await mountWelcome();
  await vi.waitFor(() => expect(pageText()).toContain("Checking"));
  expect(pageText()).not.toContain("Example Corp");
});

it("starts without importing when this connection cannot import projects", async () => {
  using _now = setup();
  setGrant(primaryId, false);
  await using _screen = await mountWelcome();
  expect(pageText()).not.toContain("Review all");

  await click("Start");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).not.toHaveBeenCalled();
});
