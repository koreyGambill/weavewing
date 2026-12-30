import {
  EnvironmentId,
  ScheduledTaskId,
  ScheduledTaskRunId,
  ThreadId,
  type ScheduledTask,
  type ScheduledTaskRun,
} from "@weave/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  tasks: [] as unknown[],
  runs: [] as unknown[],
  connected: [] as EnvironmentId[],
  creatable: new Set<EnvironmentId>(),
  toggle: vi.fn(),
  run: vi.fn(),
  remove: vi.fn(),
  other: vi.fn(),
  navigate: vi.fn(),
  environment: null as unknown,
  environments: [] as unknown[],
  shell: null as unknown,
}));

vi.mock(import("@effect/atom-react"), async (importOriginal) => ({
  ...(await importOriginal()),
  // Only permission atoms reach this hook in the tool once the state modules below are mocked.
  useAtomValue: (() => true) as never,
}));
vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: () => state.navigate,
}));
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useConnectedEnvironmentIds: () => state.connected,
  useEnvironments: (() => ({ environments: state.environments })) as never,
  useEnvironment: (() => state.environment) as never,
}));
vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useProjects: () => [],
  useProject: () => null,
  useThreadShell: (() => state.shell) as never,
  useQuietThreadShell: ((ref: unknown) =>
    ref === null || (ref as { threadId: string }).threadId === "thread:gone"
      ? null
      : {
          id: "thread:x",
          environmentId: "local",
          projectId: "project",
          lineage: {},
          runtimeMode: "full-access",
          interactionMode: "default",
        }) as never,
  useThreadTitles: () => new Map(),
}));
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: (() => ({
    data: { tasks: state.tasks, runs: state.runs, hasMore: false },
    error: null,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("./useAutomations"), async (importOriginal) => ({
  ...(await importOriginal()),
  useThreadContext: (ref) =>
    ref === null || ref.threadId === "thread:gone"
      ? null
      : { threadId: "thread:x", projectId: "project", lineage: ["thread:x"] },
}));
vi.mock(import("./useAutomationInventory"), () => ({
  useAutomationInventory: (() => ({
    entries: state.tasks.map((task) => ({ environmentId: "local", task })),
    timeZones: new Map(),
    loading: [],
    errors: [],
  })) as never,
  useCreatableEnvironments: () => state.creatable,
}));
vi.mock(import("../../state/use-atom-command"), async (importOriginal) => {
  const { serverEnvironment } = await import("../../state/server");
  return {
    ...(await importOriginal()),
    useAtomCommand: ((command: unknown) =>
      command === serverEnvironment.setScheduledTaskEnabled
        ? state.toggle
        : command === serverEnvironment.runScheduledTaskNow
          ? state.run
          : command === serverEnvironment.deleteScheduledTask
            ? state.remove
            : state.other) as never,
  };
});
vi.mock(import("../settings/ScheduledTasksSettings"), () => ({
  ScheduledTaskEditorDialog: (({
    initialEnvironmentId,
    task,
    preset,
  }: {
    initialEnvironmentId: string;
    task: ScheduledTask | null;
    preset?: Record<string, unknown>;
  }) => (
    <div role="dialog" aria-label="Automation editor" data-environment={initialEnvironmentId}>
      {task === null ? "New automation" : `Editing ${task.title}`}
      {preset === undefined
        ? ""
        : ` from ${["scheduleMode", "eventKind", "eventEveryTurns", "threadId", "threadMode"]
            .map((key) => preset[key])
            .filter((value) => value !== undefined)
            .join(" ")}`}
    </div>
  )) as never,
}));

import { act, render } from "../../../test/render";
import {
  ALL_THREADS_SCOPE,
  setPanelThreadScope,
  usePanelThreadScopes,
} from "../../panelThreadScope";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { useSideToolPreferences } from "../SideToolFrame";
import { AutomationsTool } from "./AutomationsTool";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

const task = (id: string, fields: Partial<Record<keyof ScheduledTask, unknown>>) =>
  ({
    id: ScheduledTaskId.make(id),
    title: id,
    prompt: `What ${id} does.`,
    enabled: true,
    projectId: "project",
    threadId: null,
    createdBy: "user",
    schedule: { type: "interval", everyMs: 3_600_000 },
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
    ...fields,
  }) as ScheduledTask;

function setup() {
  state.connected = [EnvironmentId.make("local")];
  state.creatable = new Set(state.connected);
  state.tasks = [
    task("Nightly gate", { nextRunAt: iso(600), lastRunAt: iso(-420), lastRunStatus: "failed" }),
    task("Name new threads", { schedule: { type: "event", event: "thread_created" } }),
    task("Idle check-in", { nextRunAt: iso(18) }),
    task("Wake after landing", {
      createdBy: "agent",
      wake: true,
      threadId: "thread",
      schedule: { type: "once", runAt: iso(60) },
      nextRunAt: iso(60),
    }),
  ];
  state.runs = [
    {
      id: ScheduledTaskRunId.make("run-1"),
      taskId: ScheduledTaskId.make("Idle check-in"),
      startedAt: iso(-30),
      endedAt: iso(-29),
      status: "quiet",
      trigger: { type: "schedule", summary: "Every hour" },
      threadId: ThreadId.make("thread"),
      messageId: null,
      notifications: [],
      error: null,
    } satisfies Partial<ScheduledTaskRun> as unknown,
  ];
  for (const spy of [state.toggle, state.run, state.remove, state.other]) {
    spy.mockReset().mockResolvedValue({ _tag: "Success" });
  }
  state.environment = null;
  state.environments = [];
  state.shell = null;
  usePanelThreadScopes.setState(usePanelThreadScopes.getInitialState());
  useThreadContextSidebarStore.setState({
    automationSelection: null,
    automationTab: "rules",
  });
  return vi.spyOn(Date, "now").mockReturnValue(NOW);
}

// Escape leaves the detail only from inside the side panel.
const Host = () => (
  <div data-side-area>
    <AutomationsTool threadRef={null} />
  </div>
);

// Browser tests load no stylesheet, so sized controls such as switches have no box to hit.
const click = async (locator: { element: () => Element }) => {
  await expect.element(locator as never).toBeEnabled();
  (locator.element() as HTMLElement).click();
};

const titles = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-automation-row]")).map(
    (row) => row.querySelector("span")?.textContent,
  );

it("lists rules soonest first and leaves agents' wakes out", async () => {
  using _now = setup();
  await using screen = await render(<Host />);
  await expect.element(screen.getByRole("button", { name: /^Idle check-in/ })).toBeInTheDocument();
  expect(titles()).toEqual(["Idle check-in", "Nightly gate", "Name new threads"]);
  expect(screen.getByText(/^Failed \d+[mhd] ago$/).elements().length).toBeGreaterThan(0);
  expect(document.body.textContent).not.toContain("Wake after landing");
  await expect.element(screen.getByText("1 agent wake pending on 1 thread")).toBeVisible();
});

it("names a script by its file, with its folder when two are named the same", async () => {
  setup();
  state.tasks = ["/work/shop/open-prs.sh", "/work/site/open-prs.sh", "/work/shop/backup.sh"].map(
    (path) =>
      task(`Runs ${path}`, { prompt: path, agent: { type: "script", path, afterwards: [] } }),
  );
  await using screen = await render(<AutomationsTool threadRef={null} />);
  for (const name of ["shop/open-prs.sh", "site/open-prs.sh", "backup.sh"])
    await expect.element(screen.getByText(name, { exact: true })).toBeVisible();
  await screen.getByText("backup.sh", { exact: true }).hover();
  await expect.element(page.getByText("/work/shop/backup.sh", { exact: true })).toBeVisible();
});

it("tells two servers of one name apart in its rows", async () => {
  using _clock = setup();
  state.connected = ["local", "copy"].map((id) => EnvironmentId.make(id));
  state.environments = state.connected.map((environmentId) => ({
    environmentId,
    label: "Workstation",
    displayUrl: `http://${environmentId}.example.test`,
  }));
  await using _screen = await render(<Host />);
  await expect.element(page.getByText(/local\.example\.test · Workstation/).first()).toBeVisible();
});

it("names a scheduled message's picture instead of showing its address", async () => {
  using _now = setup();
  const text = "Paint ![door.png](weave-context://v1/image/image_door) blue";
  state.tasks.push(
    task("Scheduled message", {
      prompt: text,
      message: { text, attachments: [] },
      wake: true,
      threadId: "thread",
      schedule: { type: "once", runAt: iso(60) },
      nextRunAt: iso(60),
    }),
  );
  await using screen = await render(<Host />);
  await expect.element(screen.getByText(/· Paint door\.png blue$/)).toBeVisible();
});

it("pauses, runs, edits and deletes a rule from its row", async () => {
  using _now = setup();
  await using screen = await render(
    <>
      <Host />
      <ConfirmDialogHost />
    </>,
  );
  await click(screen.getByRole("switch", { name: "Pause Nightly gate" }));
  expect(state.toggle).toHaveBeenCalledWith({
    environmentId: "local",
    input: { id: "Nightly gate", enabled: false },
  });
  await click(screen.getByRole("button", { name: "Run Nightly gate now" }));
  expect(state.run).toHaveBeenCalledWith({ environmentId: "local", input: { id: "Nightly gate" } });

  await click(screen.getByRole("button", { name: "Actions for Nightly gate" }));
  await click(page.getByRole("menuitem", { name: "Edit" }));
  await expect
    .element(page.getByRole("dialog", { name: "Automation editor" }))
    .toHaveTextContent("Editing Nightly gate");

  const askToDelete = async (answer: string) => {
    await click(screen.getByRole("button", { name: "Actions for Name new threads" }));
    await click(page.getByRole("menuitem", { name: "Delete" }));
    const question = page.getByText('Delete "Name new threads"?');
    await expect.element(question).toBeVisible();
    await click(page.getByRole("button", { name: answer }));
    await expect.element(question).not.toBeInTheDocument();
  };
  await askToDelete("Cancel");
  expect(state.remove).not.toHaveBeenCalled();
  await askToDelete("Confirm");
  expect(state.remove).toHaveBeenCalledExactlyOnceWith({
    environmentId: "local",
    input: { id: "Name new threads" },
  });
});

it("opens a rule's detail, returns on Escape, and opens its runs", async () => {
  using _now = setup();
  await using screen = await render(<Host />);
  await click(screen.getByRole("button", { name: /^Idle check-in/ }));
  await expect.element(screen.getByRole("heading", { name: "Idle check-in" })).toBeInTheDocument();
  await expect.element(screen.getByText("What Idle check-in does.")).toBeInTheDocument();

  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("button", { name: /^Idle check-in/ })).toHaveFocus();

  await click(screen.getByRole("button", { name: /^Idle check-in/ }));
  await click(screen.getByRole("button", { name: "All runs" }));
  const runsFilter = screen.getByRole("combobox", { name: "Filter runs by automation" });
  await expect.element(runsFilter).toHaveTextContent("Idle check-in");
  // An agent's wake is not an automation, so its runs are not a choice here.
  await click(runsFilter);
  await expect.element(page.getByRole("option", { name: "Nightly gate" })).toBeVisible();
  expect(page.getByRole("option", { name: "Wake after landing" }).elements()).toHaveLength(0);
});

it("keeps the automation chosen under Runs, on the computer it was opened for first", async () => {
  using _now = setup();
  state.connected = ["copy", "local"].map((id) => EnvironmentId.make(id));
  await using screen = await render(<Host />);
  await click(screen.getByRole("button", { name: /^Idle check-in/ }));
  await click(screen.getByRole("button", { name: "All runs" }));
  const filters = screen.getByRole("combobox", { name: "Filter runs by automation" });
  await expect.element(filters.first()).toHaveTextContent("Idle check-in");
  await expect.element(filters.nth(1)).toHaveTextContent("Select automation");

  await click(filters.first());
  await click(page.getByRole("option", { name: "Nightly gate" }));
  await expect.element(filters.first()).toHaveTextContent("Nightly gate");
  await click(screen.getByRole("tab", { name: /^Rules/ }));
  await click(screen.getByRole("tab", { name: "Runs" }));
  await expect.element(filters.first()).toHaveTextContent("Nightly gate");
});

it("shows when runs started in UTC once that is chosen", async () => {
  using _now = setup();
  await using screen = await render(<Host />);
  await click(screen.getByRole("button", { name: /^Idle check-in/ }));
  await click(screen.getByRole("button", { name: "All runs" }));
  const inUtc = screen.getByText("9 Dec 11:30", { exact: true });
  await expect.element(screen.getByText(/Every hour/)).toBeVisible();
  await expect.element(inUtc).not.toBeInTheDocument();
  await act(() => useSideToolPreferences.setState({ utc: true }));
  onTestFinished(() => {
    useSideToolPreferences.setState({ utc: false });
  });
  await expect.element(inUtc).toBeVisible();
});

it.each([
  ["local", 1],
  ["copy", 0],
])("offers a rule's switch for the open thread only where both are on %s", async (id, offers) => {
  using _now = setup();
  state.connected = ["copy", "local"].map((name) => EnvironmentId.make(name));
  setPanelThreadScope("automations", ALL_THREADS_SCOPE);
  const threadRef = { environmentId: EnvironmentId.make(id), threadId: ThreadId.make("thread:x") };
  await using screen = await render(<AutomationsTool threadRef={threadRef} />);
  await click(screen.getByRole("button", { name: /^Name new threads/ }));
  await click(screen.getByRole("button", { name: "Actions for Name new threads" }));
  await expect.element(page.getByRole("menuitem", { name: "Delete" })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Off for this thread" }).elements()).toHaveLength(
    offers,
  );
});

it("says in a rule's detail when its cost limit can't be checked for certain", async () => {
  using _now = setup();
  const [first, ...rest] = state.tasks;
  state.tasks = [{ ...first!, costLimitUnpricedModels: ["gpt-new"] }, ...rest];
  await using screen = await render(<Host />);
  await click(screen.getByRole("button", { name: /^Nightly gate/ }));
  await expect.element(screen.getByText(/no saved price for gpt-new/)).toBeVisible();
});

it("creates in a permitted environment when only another environment permits it", async () => {
  using _now = setup();
  state.connected = [EnvironmentId.make("local"), EnvironmentId.make("remote")];
  state.creatable = new Set([EnvironmentId.make("remote")]);
  await using screen = await render(<Host />);
  await click(screen.getByRole("button", { name: "New", exact: true }));
  await expect
    .element(page.getByRole("dialog", { name: "Automation editor" }))
    .toHaveAttribute("data-environment", "remote");
});

it("says there are no automations to show runs for when the only task is a wake", async () => {
  using _now = setup();
  state.tasks = (state.tasks as ScheduledTask[]).filter((candidate) => candidate.wake === true);
  await using screen = await render(<Host />);
  await click(screen.getByRole("tab", { name: "Runs" }));
  await expect.element(screen.getByText("No automations on this server.")).toBeVisible();
});

it("offers starters when there are no automations", async () => {
  using _now = setup();
  state.tasks = [];
  await using screen = await render(<Host />);
  await expect.element(screen.getByText("No automations yet")).toBeInTheDocument();
  await click(screen.getByRole("button", { name: "New automation: Every N turns" }));
  await expect
    .element(page.getByRole("dialog", { name: "Automation editor" }))
    .toHaveTextContent("New automation from event run_ended 5");
});

it("says when no automation reaches the scoped thread and offers a way out", async () => {
  using _now = setup();
  state.tasks = (state.tasks as ScheduledTask[]).filter(
    (candidate) =>
      candidate.wake === true ||
      (candidate.schedule.type !== "event" && candidate.createdBy === "user"),
  );
  usePanelThreadScopes.setState({
    automations: {
      kind: "thread",
      thread: { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread:x") },
    },
  });
  await using screen = await render(<Host />);
  await expect.element(screen.getByText("No automations apply to this thread")).toBeInTheDocument();
  await expect
    .element(screen.getByText("2 automations apply to other threads and projects."))
    .toBeInTheDocument();
  // Another thread's wake is not counted while the tool shows one thread.
  expect(screen.getByText(/agent wake/).elements()).toHaveLength(0);
  await click(screen.getByRole("button", { name: "New for this thread" }));
  await expect
    .element(page.getByRole("dialog", { name: "Automation editor" }))
    .toHaveTextContent("New automation from thread:x continue");
  await click(screen.getByRole("button", { name: "Show all threads" }));
  await expect.element(screen.getByRole("button", { name: /^Idle check-in/ })).toBeInTheDocument();
  await expect.element(screen.getByText("1 agent wake pending on 1 thread")).toBeVisible();
});

it("opens on the rules that reach the attached thread, and on every rule with none", async () => {
  using _now = setup();
  const attached = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("thread:x"),
  };
  await using screen = await render(
    <div data-side-area>
      <AutomationsTool threadRef={attached} />
    </div>,
  );
  await expect.element(screen.getByText(/^This thread/)).toBeInTheDocument();
  await click(screen.getByRole("button", { name: "Show automations for every thread" }));
  await expect.element(screen.getByRole("button", { name: /^Idle check-in/ })).toBeInTheDocument();
  expect(screen.getByText(/^This thread/).elements()).toHaveLength(0);
});

it("offers the attached thread an idle check-in once, inside its rules list only", async () => {
  using _now = setup();
  state.environment = {
    serverConfig: { environment: { capabilities: { idleWorkCheckins: true } } },
  };
  state.shell = { projectId: "project", lineage: {} };
  state.tasks = [task("Thread review", { threadId: "thread:x" })];
  const attached = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("thread:x"),
  };
  await using screen = await render(
    <div data-side-area>
      <AutomationsTool threadRef={attached} />
    </div>,
  );
  const offer = screen.getByRole("button", { name: /^Enable idle work check-in/ });
  await expect.element(offer).toBeVisible();
  const list = offer.element().closest(".overflow-y-auto");
  expect(list?.querySelector("[data-automation-row]")).not.toBeNull();
  expect(titles()).toEqual(["Thread review"]);
  await click(offer);
  expect(state.other).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({ threadId: "thread:x", title: "Idle work check-in" }),
    }),
  );
  await click(screen.getByRole("tab", { name: "Runs" }));
  expect(
    screen.getByRole("button", { name: /^Enable idle work check-in/ }).elements(),
  ).toHaveLength(0);
});

it("offers the idle check-in under the This thread badge and drops it for every thread", async () => {
  using _now = setup();
  state.environment = {
    serverConfig: { environment: { capabilities: { idleWorkCheckins: true } } },
  };
  state.shell = { projectId: "project", lineage: {} };
  state.tasks = [task("Thread review", { threadId: "thread:x" })];
  const attached = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("thread:x"),
  };
  await using screen = await render(
    <div data-side-area>
      <AutomationsTool threadRef={attached} />
    </div>,
  );
  const offer = screen.getByRole("button", { name: /^Enable idle work check-in/ });
  await expect.element(offer).toBeVisible();
  const showEvery = screen.getByRole("button", { name: "Show automations for every thread" });
  expect(showEvery.element().compareDocumentPosition(offer.element())).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  await click(showEvery);
  await expect.element(showEvery).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /^Enable idle work check-in/ }).elements(),
  ).toHaveLength(0);
});

it("offers no idle check-in to a thread that has one", async () => {
  using _now = setup();
  state.environment = {
    serverConfig: { environment: { capabilities: { idleWorkCheckins: true } } },
  };
  state.shell = { projectId: "project", lineage: {} };
  state.tasks = [
    task("Idle work check-in", {
      threadId: "thread:x",
      schedule: { type: "interval", everyMs: 1_800_000, idleCheckin: true },
    }),
  ];
  await using screen = await render(
    <AutomationsTool
      threadRef={{
        environmentId: EnvironmentId.make("local"),
        threadId: ThreadId.make("thread:x"),
      }}
    />,
  );
  await expect.element(screen.getByRole("cell", { name: "This thread" })).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /^Enable idle work check-in/ }).elements(),
  ).toHaveLength(0);
});

it("shows no This thread badge while it lists every rule for an archived thread", async () => {
  using _now = setup();
  const gone = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("thread:gone"),
  };
  await using screen = await render(
    <div data-side-area>
      <AutomationsTool threadRef={gone} />
    </div>,
  );
  await expect.element(screen.getByRole("button", { name: /^Idle check-in/ })).toBeInTheDocument();
  expect(titles()).toEqual(["Idle check-in", "Nightly gate", "Name new threads"]);
  expect(screen.getByText(/^This thread/).elements()).toHaveLength(0);
});

it("returns from a rule's detail on Escape outside the side panel, as on its page or in a tile", async () => {
  using _now = setup();
  await using screen = await render(<AutomationsTool threadRef={null} />);
  await click(screen.getByRole("button", { name: /^Idle check-in/ }));
  await expect.element(screen.getByRole("heading", { name: "Idle check-in" })).toBeInTheDocument();
  (screen.getByRole("button", { name: "Run now" }).element() as HTMLElement).focus();

  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("button", { name: /^Idle check-in/ })).toHaveFocus();
});

it.each([
  ["new_thread", null, "Supervised, Plan mode"],
  ["continue", "thread:x", "Full access, from the thread it runs in"],
  ["fresh_session", "thread:x", "Full access, from the thread it runs in"],
  ["continue", "thread:gone", "Those of the thread it runs in"],
  ["triggering_thread", null, "Those of the thread that triggers it"],
])(
  "says which permissions the runs of a %s automation have",
  async (threadMode, threadId, says) => {
    using _now = setup();
    state.tasks = [
      task("Tidy up", {
        threadMode,
        threadId,
        runtimeMode: "approval-required",
        interactionMode: "plan",
      }),
    ];
    await using screen = await render(<Host />);
    await click(screen.getByRole("button", { name: /^Tidy up/ }));
    const name = screen.getByText("Permissions", { exact: true });
    await expect.element(name).toBeInTheDocument();
    expect(name.element().nextElementSibling?.textContent).toBe(says);
  },
);

it("lists runs on the clock chosen in Settings", async () => {
  using _now = setup();
  const previous = getClientSettings();
  using _settings = { [Symbol.dispose]: () => __setClientSettingsForTests(previous) };
  __setClientSettingsForTests({ ...previous, timestampFormat: "24-hour" });
  await using screen = await render(<Host />);
  await click(screen.getByRole("button", { name: /^Idle check-in/ }));
  const run = screen.getByText(/ \d\d:\d\d$/);
  await expect.element(run).toBeInTheDocument();
});
