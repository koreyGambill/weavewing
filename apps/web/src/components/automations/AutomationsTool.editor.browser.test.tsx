import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ServerProvider,
  type ScheduledTask,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { CODEX_PROVIDER } from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { usePanelThreadScopes } from "../../panelThreadScope";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { AutomationsTool } from "./AutomationsTool";

// The tool opens the real Settings editor. Nothing here provides a Settings scope, as in the
// side panel, a tile or the full-page view, so the editor must work without one.

const environmentId = EnvironmentId.make("laptop");
const projectId = ProjectId.make("project");
const decodeServerProvider = Schema.decodeUnknownSync(ServerProvider);

const existing: ScheduledTask = {
  id: ScheduledTaskId.make("nightly"),
  title: "Review issues",
  prompt: "Review open issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 3_600_000 },
  projectId,
  threadId: null,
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

const state = vi.hoisted(() => ({
  tasks: [] as unknown[],
  upsert: vi.fn(),
}));

function environment() {
  return {
    environmentId,
    label: "Laptop",
    connection: { phase: "connected" },
    serverConfig: {
      environment: {
        platform: "linux",
        capabilities: {
          oneTimeSchedules: true,
          automations: true,
          eventTriggers: true,
          scheduledTaskThreadModes: true,
        },
      },
    },
    entry: { target: { _tag: "PrimaryConnectionTarget" } },
  };
}

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: () => vi.fn(),
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const allowed = Atom.make(true);
  const providers = Atom.make<ReadonlyArray<ServerProvider>>(() => [
    decodeServerProvider(CODEX_PROVIDER),
  ]);
  const permitted = <T extends object>(command: T) => ({
    ...command,
    permissionAtom: () => allowed,
  });
  const environment = actual.serverEnvironment;
  return {
    ...actual,
    serverEnvironment: {
      ...environment,
      providersValueAtom: () => providers,
      upsertScheduledTask: { ...permitted(environment.upsertScheduledTask), run: state.upsert },
      deleteScheduledTask: permitted(environment.deleteScheduledTask),
      setScheduledTaskEnabled: permitted(environment.setScheduledTaskEnabled),
      setScheduledTaskThreadEnabled: permitted(environment.setScheduledTaskThreadEnabled),
      runScheduledTaskNow: permitted(environment.runScheduledTaskNow),
    },
  };
});
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((request: unknown) => ({
    data: request === null ? null : { tasks: state.tasks, runs: [], refs: [], hasMore: false },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useConnectedEnvironmentIds: () => [environmentId],
  useEnvironment: (() => environment()) as never,
  useEnvironments: (() => ({ environments: [environment()] })) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [
    {
      id: projectId,
      environmentId,
      title: "Project",
      workspaceRoot: "/work/project",
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-09-17T00:00:00.000Z",
      updatedAt: "2026-09-17T00:00:00.000Z",
      scripts: [],
    },
  ]) as never,
  useProject: () => null,
  useThreadShell: () => null,
  useQuietThreadShell: () => null,
  useQuietThreadShells: () => [],
}));
vi.mock(import("../../state/channels"), async (original) => ({
  ...(await original()),
  channelsAtom: Atom.make(() => [
    {
      channel: { id: "8c1b8a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b", name: "Builds" },
      environmentId: "laptop",
      label: "Builds",
      key: "laptop:8c1b8a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b",
    },
  ]) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => DEFAULT_UNIFIED_SETTINGS) as never,
}));
vi.mock(import("./useAutomationInventory"), () => ({
  useAutomationInventory: (() => ({
    entries: state.tasks.map((task) => ({ environmentId, task })),
    timeZones: new Map(),
    loading: [],
    errors: [],
  })) as never,
  useCreatableEnvironments: () => new Set([environmentId]),
}));

function setup(tasks: ReadonlyArray<ScheduledTask>) {
  state.tasks = [...tasks];
  state.upsert.mockReset().mockResolvedValue({ _tag: "Success", value: { task: existing } });
  usePanelThreadScopes.setState(usePanelThreadScopes.getInitialState());
  useThreadContextSidebarStore.setState({
    automationSelection: null,
    automationTab: "rules",
  });
}

const editor = () => page.getByRole("dialog");

const ENTRY_POINTS = [
  "New automation: Every N turns",
  "New automation: On new thread",
  "New automation: Daily at a time",
  "Start from scratch",
] as const;

it.each(ENTRY_POINTS)(
  'opens a new automation\'s editor from "%s" without a Settings scope',
  async (entry) => {
    setup([]);
    await using screen = await render(<AutomationsTool threadRef={null} />);
    await userEvent.click(screen.getByRole("button", { name: entry }));
    await expect.element(editor().getByRole("heading", { name: "New automation" })).toBeVisible();
    if (entry === "New automation: Every N turns") {
      await expect.element(editor().getByRole("spinbutton", { name: /^Every/ })).toHaveValue(5);
    }
  },
);

it("opens a new automation's editor from New without a Settings scope", async () => {
  setup([existing]);
  await using screen = await render(<AutomationsTool threadRef={null} />);
  await userEvent.click(screen.getByRole("button", { name: "New", exact: true }));
  await expect.element(editor().getByRole("heading", { name: "New automation" })).toBeVisible();
});

it("opens an automation once it is created, whatever the list was filtered to", async () => {
  setup([existing]);
  await using screen = await render(<AutomationsTool threadRef={null} />);
  await userEvent.click(screen.getByRole("button", { name: "Filter automations" }));
  await userEvent.click(page.getByRole("menuitemradio", { name: "Paused" }));
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByText("No automations match.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "New", exact: true }));
  await userEvent.fill(editor().getByRole("textbox", { name: "Name" }), "Review issues");
  await userEvent.fill(editor().getByRole("textbox", { name: "Prompt" }), "Review open issues");
  await userEvent.click(editor().getByRole("button", { name: "Create automation" }));
  await expect.element(screen.getByRole("heading", { name: "Review issues" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Back to automations" }));
  await expect
    .element(screen.getByRole("button", { name: "Actions for Review issues" }))
    .toBeVisible();
});

it("edits and saves an automation without a Settings scope", async () => {
  setup([existing]);
  await using screen = await render(<AutomationsTool threadRef={null} />);
  await userEvent.click(screen.getByRole("button", { name: "Actions for Review issues" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Edit" }));
  const name = editor().getByRole("textbox", { name: "Name" });
  await expect.element(name).toHaveValue("Review issues");
  await userEvent.fill(name, "Review stale issues");
  await userEvent.click(editor().getByRole("button", { name: "Save automation" }));
  await vi.waitFor(() =>
    expect(state.upsert).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      {
        environmentId,
        input: expect.objectContaining({ id: existing.id, title: "Review stale issues" }),
      },
      undefined,
    ),
  );
});

it("saves a turn-ended automation that runs at a context percent", async () => {
  setup([
    { ...existing, schedule: { type: "event", event: "run_ended", everyTurns: 5 }, turnCount: 0 },
  ]);
  await using screen = await render(<AutomationsTool threadRef={null} />);
  await userEvent.click(screen.getByRole("button", { name: "Actions for Review issues" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Edit" }));
  await userEvent.fill(editor().getByRole("spinbutton", { name: /^Every/ }), "");
  await userEvent.fill(editor().getByRole("spinbutton", { name: /^At context/ }), "80");
  await userEvent.click(editor().getByRole("button", { name: "Save automation" }));
  await vi.waitFor(() =>
    expect(state.upsert).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      {
        environmentId,
        input: expect.objectContaining({
          id: existing.id,
          schedule: expect.objectContaining({ event: "run_ended", contextPercent: 80 }),
        }),
      },
      undefined,
    ),
  );
});

it("does not offer the triggering thread as a destination for a timed automation", async () => {
  setup([existing]);
  await using screen = await render(<AutomationsTool threadRef={null} />);
  await userEvent.click(screen.getByRole("button", { name: "Actions for Review issues" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Edit" }));
  await userEvent.click(editor().getByRole("combobox", { name: "Destination" }));
  await expect.element(page.getByRole("option", { name: "New thread each run" })).toBeVisible();
  await expect
    .element(page.getByRole("option", { name: "The thread that triggered the run" }))
    .not.toBeInTheDocument();
});

it("saves an event automation that runs in the thread that triggered it", async () => {
  const eventTask: ScheduledTask = {
    ...existing,
    title: "Save record",
    schedule: { type: "event", event: "run_ended", contextPercent: 80 },
  };
  setup([eventTask]);
  await using screen = await render(<AutomationsTool threadRef={null} />);
  await userEvent.click(screen.getByRole("button", { name: "Actions for Save record" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Edit" }));
  await userEvent.click(editor().getByRole("combobox", { name: "Destination" }));
  await userEvent.click(page.getByRole("option", { name: "The thread that triggered the run" }));
  await userEvent.click(editor().getByRole("button", { name: "Save automation" }));
  await vi.waitFor(() =>
    expect(state.upsert).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      {
        environmentId,
        input: expect.objectContaining({
          id: eventTask.id,
          threadId: null,
          threadMode: "triggering_thread",
        }),
      },
      undefined,
    ),
  );
});

it("saves a turn-ended automation that skips runs after a tool call", async () => {
  setup([{ ...existing, schedule: { type: "event", event: "run_ended", everyTurns: 20 } }]);
  await using screen = await render(<AutomationsTool threadRef={null} />);
  await userEvent.click(screen.getByRole("button", { name: "Actions for Review issues" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Edit" }));
  await userEvent.fill(
    editor().getByRole("textbox", { name: "Skip if this tool was used" }),
    " question_ask ",
  );
  await userEvent.click(editor().getByRole("button", { name: "Save automation" }));
  await vi.waitFor(() =>
    expect(state.upsert).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      {
        environmentId,
        input: expect.objectContaining({
          schedule: expect.objectContaining({ everyTurns: 20, unlessToolUsed: "question_ask" }),
        }),
      },
      undefined,
    ),
  );
});

const TEMPLATE_CASES = [
  {
    template: "Checkpoint before compaction",
    prompt: /^Your context is about 80% full\.(?!.*checklist).*goals.*tickets/,
    fields: [{ name: /^At context/, value: 80 }],
    schedule: { type: "event", event: "run_ended", contextPercent: 80, unlessToolUsed: "" },
  },
  {
    template: "Tool reminder",
    prompt: /^Reminder only: question_ask exists/,
    fields: [{ name: /^Every/, value: 20 }],
    schedule: {
      type: "event",
      event: "run_ended",
      everyTurns: 20,
      contextPercent: 0,
      unlessToolUsed: "question_ask",
    },
  },
] as const;

it.each(TEMPLATE_CASES)(
  'fills and saves the "$template" template in the triggering thread',
  async ({ template, prompt, fields, schedule }) => {
    setup([existing]);
    await using screen = await render(<AutomationsTool threadRef={null} />);
    await userEvent.click(screen.getByRole("button", { name: "New from template" }));
    await userEvent.click(page.getByRole("menuitem", { name: template }));
    await expect.element(editor().getByRole("heading", { name: "New automation" })).toBeVisible();
    await expect.element(editor().getByRole("textbox", { name: "Name" })).toHaveValue(template);
    for (const field of fields) {
      await expect
        .element(editor().getByRole("spinbutton", { name: field.name }))
        .toHaveValue(field.value);
    }
    await expect
      .element(editor().getByRole("combobox", { name: "Destination" }))
      .toHaveTextContent("The thread that triggered the run");
    await userEvent.click(editor().getByRole("button", { name: "Create automation" }));
    await vi.waitFor(() =>
      expect(state.upsert).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        {
          environmentId,
          input: expect.objectContaining({
            title: template,
            prompt: expect.stringMatching(prompt),
            threadId: null,
            threadMode: "triggering_thread",
            schedule: expect.objectContaining(schedule),
          }),
        },
        undefined,
      ),
    );
    const saved = state.upsert.mock.calls[0]?.[1].input.schedule;
    expect(saved).not.toHaveProperty("projectId");
  },
);

it("offers the templates from the menu of a narrow panel that already has a rule", async () => {
  setup([existing]);
  await using screen = await render(
    <div style={{ width: 300 }}>
      <AutomationsTool threadRef={null} />
    </div>,
  );
  await expect
    .element(screen.getByRole("button", { name: "New from template" }))
    .not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Automations actions" }));
  await userEvent.click(page.getByRole("menuitem", { name: "New from template" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Tool reminder" }));
  await expect
    .element(editor().getByRole("textbox", { name: "Name" }))
    .toHaveValue("Tool reminder");
});

it("hides a new thread's settings while runs go to the triggering thread, and restores them", async () => {
  setup([existing]);
  await using screen = await render(<AutomationsTool threadRef={null} />);
  await userEvent.click(screen.getByRole("button", { name: "New from template" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Checkpoint before compaction" }));
  const threadSettings = () => [
    editor().getByRole("combobox", { name: "Project" }),
    editor().getByRole("combobox", { name: "Workspace" }),
    editor().getByText("Model", { exact: true }),
  ];
  for (const field of threadSettings()) await expect.element(field).not.toBeInTheDocument();
  await userEvent.click(editor().getByRole("combobox", { name: "Destination" }));
  await userEvent.click(page.getByRole("option", { name: "New thread each run" }));
  for (const field of threadSettings()) await expect.element(field).toBeVisible();
  const workspace = editor().getByRole("combobox", { name: "Workspace" });
  await userEvent.click(workspace);
  await userEvent.click(page.getByRole("option", { name: "Use the project checkout" }));
  await expect.element(workspace).toHaveTextContent("Use the project checkout");
  await userEvent.click(editor().getByRole("combobox", { name: "Destination" }));
  await userEvent.click(page.getByRole("option", { name: "The thread that triggered the run" }));
  for (const field of threadSettings()) await expect.element(field).not.toBeInTheDocument();
  await userEvent.click(editor().getByRole("combobox", { name: "Destination" }));
  await userEvent.click(page.getByRole("option", { name: "New thread each run" }));
  await expect.element(workspace).toHaveTextContent("Use the project checkout");
});

it("fills the channel routing template, marks a missing channel inline, and saves the chosen one", async () => {
  setup([existing]);
  await using screen = await render(<AutomationsTool threadRef={null} />);
  await userEvent.click(screen.getByRole("button", { name: "New from template" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Route channel posts" }));
  await userEvent.click(editor().getByRole("button", { name: "Create automation" }));
  expect(state.upsert).not.toHaveBeenCalled();
  const channel = editor().getByRole("combobox", { name: "When a post arrives in" });
  await expect.element(channel).toHaveFocus();
  await expect.element(channel).toHaveAttribute("aria-invalid", "true");
  await expect
    .element(channel)
    .toHaveAccessibleDescription("Choose the channel whose posts run this automation.");
  await userEvent.click(channel);
  await userEvent.click(page.getByRole("option", { name: "Builds" }));
  await expect.element(channel).not.toHaveAttribute("aria-invalid");
  await userEvent.click(editor().getByRole("combobox", { name: "Destination" }));
  // Before the list is open, Escape would close the whole editor.
  await expect.element(page.getByRole("option", { name: "New thread each run" })).toBeVisible();
  await expect
    .element(page.getByRole("option", { name: "The thread that triggered the run" }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(editor().getByRole("button", { name: "Create automation" }));
  await vi.waitFor(() =>
    expect(state.upsert).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      {
        environmentId,
        input: expect.objectContaining({
          title: "Route channel posts",
          prompt: expect.stringMatching(/^A post arrived in a channel you watch\./),
          threadMode: "new_thread",
          schedule: {
            type: "event",
            event: "channel_post",
            wakeOnRepeats: false,
            channelId: "8c1b8a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b",
            cooldownSeconds: 60,
          },
        }),
      },
      undefined,
    ),
  );
});
