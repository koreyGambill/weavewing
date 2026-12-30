import { RegistryContext } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import type { ReactNode } from "react";
import { Atom, AtomRegistry } from "effect/reactivity";
import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ServerProvider,
  ThreadId,
  type ScheduledTask,
  type WorktreeProvider,
} from "@weave/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { CODEX_PROVIDER } from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { ScheduledTaskEditorDialog, ScheduledTasksSettings } from "./ScheduledTasksSettings";
import { ConfirmDialogHost } from "../ConfirmDialogHost";

const decodeServerProvider = Schema.decodeUnknownSync(ServerProvider);
const environmentId = EnvironmentId.make("laptop");
const projectId = ProjectId.make("project");
const movedProjectId = ProjectId.make("moved-project");
const task: ScheduledTask = {
  id: ScheduledTaskId.make("nightly"),
  title: "Review issues",
  prompt: "Review open issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId,
  threadId: ThreadId.make("older-thread"),
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-09-17T00:00:00.000Z",
  updatedAt: "2026-09-17T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

// Stands in for the thread family read the editor makes when the shell lacks the bound thread.
const threadFamilyRead = {
  snapshotSequence: 1,
  threads: [
    {
      id: task.threadId,
      title: "Fix login bug",
      get projectId() {
        return state.boundProjectId;
      },
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
    },
  ],
};

const state = vi.hoisted(() => ({
  connected: true,
  boundProjectId: null as ProjectId | null,
  tasksLoaded: true,
  secondary: false,
  allScope: false,
  workspaceStrategy: { type: "root" } as ScheduledTask["workspaceStrategy"],
  worktreeProvider: "weave" as WorktreeProvider,
  providerAvailable: false,
  upsert: vi.fn(),
  remove: vi.fn(),
}));
const secondaryId = EnvironmentId.make("secondary");
const permissions = new Map<string, Atom.Writable<boolean>>();

function setup() {
  state.connected = true;
  state.boundProjectId = projectId;
  state.workspaceStrategy = task.workspaceStrategy;
  state.worktreeProvider = "weave";
  state.providerAvailable = false;
  state.upsert.mockReset().mockResolvedValue({ _tag: "Success", value: { task } });
  state.tasksLoaded = true;
  state.remove.mockReset().mockResolvedValue({ _tag: "Success", value: { id: task.id } });
  state.secondary = false;
  state.allScope = false;
  permissions.clear();
  permissions.set(environmentId, Atom.make(true));
  permissions.set(secondaryId, Atom.make(true));
  permissions.set("", Atom.make(false));
}

function secondaryEnvironment() {
  return { ...environment(), environmentId: secondaryId, label: "Secondary" };
}

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));

function environment() {
  return {
    environmentId,
    label: "Laptop",
    connection: { phase: state.connected ? "connected" : "disconnected" },
    serverConfig: state.connected
      ? {
          environment: {
            platform: "linux",
            capabilities: { oneTimeSchedules: true, automations: true, scripts: true },
          },
        }
      : null,
  };
}

vi.mock(import("./SettingsScopeContext"), async (original) => {
  const scope = () => {
    const entry = environment();
    return {
      scope: { kind: "all", label: "All", members: [], environmentIds: [environmentId] },
      environments: state.secondary ? [entry, secondaryEnvironment()] : [entry],
      connectedEnvironments: state.connected
        ? state.secondary
          ? [entry, secondaryEnvironment()]
          : [entry]
        : [],
      environment: state.allScope ? null : entry,
      target: null,
      targets: [],
    };
  };
  return {
    ...(await original()),
    useSettingsScope: scope as never,
    // The page under test renders without the Settings route's provider, so the editor dialog
    // supplies its own; it passes the scope mocked above straight through.
    SettingsScopeProvider: (({ children }: { children: ReactNode }) => children) as never,
  };
});
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const providers = Atom.make<ReadonlyArray<ServerProvider>>(() => [
    decodeServerProvider(CODEX_PROVIDER),
  ]);
  const noProviders = Atom.make<ReadonlyArray<ServerProvider>>([]);

  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: () => (state.providerAvailable ? providers : noProviders),
      deleteScheduledTask: {
        ...actual.serverEnvironment.deleteScheduledTask,
        run: state.remove,
      },
      upsertScheduledTask: {
        ...actual.serverEnvironment.upsertScheduledTask,
        run: state.upsert,
        permissionAtom: (id: string | null) => permissions.get(id ?? "")!,
      },
    },
  };
});
vi.mock(import("../../state/scripts"), async (original) => {
  const actual = await original();
  const allowed = Atom.make(true);
  return {
    ...actual,
    updateScripts: { ...actual.updateScripts, permissionAtom: () => allowed },
  };
});
vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    threadFamilies: { ...actual.threadFamilies, familyAtom: (() => threadFamilyRead) as never },
  };
});
// Mirrors the real query: a null request (disconnected environment) has no data.
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((request: unknown) => ({
    data:
      request === null || request === threadFamilyRead
        ? request
        : {
            tasks: state.tasksLoaded
              ? [{ ...task, workspaceStrategy: state.workspaceStrategy }]
              : [],
            folders: [{ scripts: [{ path: "/scripts/open-prs.sh", name: "Open pull requests" }] }],
          },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: ((id: EnvironmentId) =>
    id === secondaryId ? secondaryEnvironment() : environment()) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [
    { id: projectId, environmentId, title: "Project" },
    { id: movedProjectId, environmentId, title: "Moved project" },
  ]) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => ({
    ...DEFAULT_UNIFIED_SETTINGS,
    worktreeProvider: state.worktreeProvider,
  })) as never,
}));

describe("ScheduledTasksSettings", () => {
  it("switches a new automation between running an agent and reviewing threads", async () => {
    setup();
    await using screen = await render(<ScheduledTasksSettings />);
    await userEvent.click(screen.getByRole("button", { name: "New automation" }));
    const prompt = screen.getByRole("textbox", { name: "Prompt" });
    await expect.element(prompt).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Reviews threads" }));
    await expect.element(screen.getByRole("textbox", { name: "Rule 1 title" })).toBeVisible();
    await expect.element(prompt).not.toBeInTheDocument();
    // A new review starts paused.
    await expect.element(screen.getByRole("switch", { name: "Enabled" })).not.toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Add rule" }));
    await expect.element(screen.getByRole("textbox", { name: "Rule 2 title" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Runs an agent" }));
    await expect.element(screen.getByRole("textbox", { name: "Prompt" })).toBeVisible();
  });
  it("saves a script to run at set times without asking for a prompt or a model", async () => {
    setup();
    await using screen = await render(<ScheduledTasksSettings />);
    await userEvent.click(screen.getByRole("button", { name: "New automation" }));
    await userEvent.fill(page.getByLabelText("Name"), "Open pull requests");
    await userEvent.click(page.getByRole("button", { name: "Runs a script" }));
    await expect.element(page.getByRole("textbox", { name: "Prompt" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Webhook" })).not.toBeInTheDocument();
    await userEvent.click(page.getByLabelText("Script", { exact: true }));
    await userEvent.click(page.getByRole("option", { name: /^Open pull requests/ }));
    await expect.element(page.getByRole("spinbutton", { name: "Run every" })).toHaveValue(1);
    const unit = page.getByRole("combobox", { name: "Unit" });
    await expect.element(unit).toHaveTextContent("hour");
    await userEvent.fill(page.getByRole("spinbutton", { name: "Run every" }), "2");
    await expect.element(unit).toHaveTextContent("hours");
    await userEvent.click(page.getByRole("button", { name: "Create automation" }));
    await vi.waitFor(() => expect(state.upsert).toHaveBeenCalledOnce());
    expect(state.upsert.mock.calls[0]![1]).toMatchObject({
      environmentId,
      input: {
        title: "Open pull requests",
        schedule: { type: "interval", everyMs: 7_200_000 },
        agent: { type: "script", path: "/scripts/open-prs.sh", afterwards: [] },
      },
    });
  });
  it("only deletes a scheduled task after confirmation, including after cancelling", async () => {
    setup();
    await using screen = await render(
      <>
        <ScheduledTasksSettings />
        <ConfirmDialogHost />
      </>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Actions for Review issues" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Delete", exact: true }));
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    expect(state.remove).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
    expect(state.remove).not.toHaveBeenCalled();
    await expect
      .element(screen.getByRole("button", { name: "Actions for Review issues" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Actions for Review issues" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Delete", exact: true }));
    await userEvent.click(page.getByRole("button", { name: "Confirm", exact: true }));
    await vi.waitFor(() =>
      expect(state.remove).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        {
          environmentId,
          input: { id: task.id },
        },
        undefined,
      ),
    );
  });

  it("creates on a permitted secondary and reacts to permission changes", async () => {
    setup();
    state.secondary = true;
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    registry.set(permissions.get(environmentId)!, false);
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <ScheduledTasksSettings />
      </RegistryContext.Provider>,
    );
    const create = screen.getByRole("button", { name: "New automation" });
    await expect.element(create).toBeEnabled();
    await act(() => registry.set(permissions.get(secondaryId)!, false));
    await expect.element(create).toBeDisabled();
    await act(() => registry.set(permissions.get(secondaryId)!, true));
    await expect.element(create).toBeEnabled();
    await create.click();
    await expect.element(page.getByLabelText("Runs on")).toHaveTextContent("Secondary");
  });

  it("offers a new task only the environments where creation is permitted", async () => {
    setup();
    state.secondary = true;
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    registry.set(permissions.get(environmentId)!, false);
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <ScheduledTasksSettings />
      </RegistryContext.Provider>,
    );
    await screen.getByRole("button", { name: "New automation" }).click();
    await page.getByLabelText("Runs on").click();
    await expect.element(page.getByRole("option", { name: "Secondary" })).toBeVisible();
    await expect.element(page.getByRole("option", { name: "Laptop" })).not.toBeInTheDocument();
  });

  it("explains a new task opened on an environment that forbids creation", async () => {
    setup();
    state.secondary = true;
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    registry.set(permissions.get(environmentId)!, false);
    // The Automations tool opens the editor on a thread's environment, which may forbid creation.
    await using _screen = await render(
      <RegistryContext.Provider value={registry}>
        <ScheduledTaskEditorDialog
          initialEnvironmentId={environmentId}
          task={null}
          onClose={vi.fn()}
        />
      </RegistryContext.Provider>,
    );
    await expect
      .element(
        page.getByText("You don't have permission to create automations on this environment."),
      )
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Create automation" })).toBeDisabled();
    await page.getByLabelText("Runs on").click();
    await expect.element(page.getByRole("option", { name: "Laptop" })).toBeVisible();
    await expect.element(page.getByRole("option", { name: "Secondary" })).toBeVisible();
    await page.getByRole("option", { name: "Secondary" }).click();
    await expect
      .element(
        page.getByText("You don't have permission to create automations on this environment."),
      )
      .not.toBeInTheDocument();
  });

  it("keeps the permitted representative as the creation target", async () => {
    setup();
    state.secondary = true;
    await using screen = await render(<ScheduledTasksSettings />);
    await screen.getByRole("button", { name: "New automation" }).click();
    await expect.element(page.getByLabelText("Runs on")).toHaveTextContent("Laptop");
  });

  it("disables creation without a connected target", async () => {
    setup();
    state.connected = false;
    await using screen = await render(<ScheduledTasksSettings />);
    await expect.element(screen.getByRole("button", { name: "New automation" })).toBeDisabled();
  });

  it("keeps a linked task's unsaved edits across a disconnect and reconnect", async () => {
    setup();
    await using screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await expect.element(page.getByRole("dialog").getByText("Fix login bug")).toBeVisible();
    const name = page.getByRole("dialog").getByRole("textbox", { name: "Name" });
    await expect.element(name).toHaveValue("Review issues");
    await userEvent.fill(name, "Review stale issues");

    state.connected = false;
    await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);

    await expect.element(name).toHaveValue("Review stale issues");

    state.connected = true;
    await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);
    await expect.element(name).toHaveValue("Review stale issues");
  });

  it("edits a moved task in its thread's live project and keeps its saved worktree", async () => {
    setup();
    state.boundProjectId = movedProjectId;
    state.worktreeProvider = "off";
    state.providerAvailable = true;
    state.workspaceStrategy = { type: "worktree", baseRef: "release", branch: "scheduled/review" };
    await using screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await expect
      .element(screen.getByRole("combobox", { name: "Project" }))
      .toHaveTextContent("Moved project");
    await userEvent.click(screen.getByRole("button", { name: "Save automation" }));
    await vi.waitFor(() =>
      expect(state.upsert).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        {
          environmentId,
          input: expect.objectContaining({
            projectId: movedProjectId,
            threadId: task.threadId,
            workspaceStrategy: state.workspaceStrategy,
          }),
        },
        undefined,
      ),
    );
  });

  it("sends an explicit detach when the project picker returns to the stored project", async () => {
    setup();
    state.boundProjectId = movedProjectId;
    state.providerAvailable = true;
    await using screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    const project = screen.getByRole("combobox", { name: "Project" });
    await expect.element(project).toHaveTextContent("Moved project");
    await userEvent.click(project);
    await userEvent.click(page.getByRole("option", { name: "Project", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Save automation" }));
    await vi.waitFor(() =>
      expect(state.upsert).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        {
          environmentId,
          input: expect.objectContaining({
            projectId,
            threadId: null,
            detachFromThread: true,
          }),
        },
        undefined,
      ),
    );
  });

  it("offers no model choice for a task bound to a thread, whose runs use the thread's model", async () => {
    setup();
    await using _screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await expect.element(page.getByRole("dialog").getByText("Fix login bug")).toBeVisible();
    const enabledPicker = document.querySelector(
      '[role="dialog"] [data-chat-provider-model-picker]:not(:disabled)',
    );
    expect(enabledPicker).toBeNull();
    await expect
      .element(page.getByRole("dialog").getByRole("button", { name: "gpt-5.5", exact: true }))
      .toBeDisabled();
  });

  it("keeps an editor the user opened when the linked task loads later", async () => {
    setup();
    state.tasksLoaded = false;
    await using screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await userEvent.click(page.getByRole("button", { name: "New automation" }));
    const dialog = page.getByRole("dialog");
    const name = dialog.getByRole("textbox", { name: "Name" });
    await userEvent.fill(name, "My draft");

    state.tasksLoaded = true;
    await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);

    await expect
      .element(dialog.getByRole("heading", { name: "New automation" }))
      .toBeInTheDocument();
    await expect.element(name).toHaveValue("My draft");
  });
});
