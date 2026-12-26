import { RegistryContext } from "@effect/atom-react";
import { DEFAULT_WEBHOOK_PROMPT } from "@weave/client-runtime/scheduled-task-webhook";
import {
  EnvironmentId,
  AuthOrchestrationReadScope,
  DEFAULT_REVIEW_TARGETS,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type ScheduledTask,
  type ScheduledTaskGrant,
  type ScheduledTaskListResult,
  type ScheduledTaskReviewAgent,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    upsert: vi.fn(),
    alert: vi.fn(),
    selection: vi.fn(),
    search: vi.fn(),
    threadLinkMetadata: vi.fn(),
    archive: vi.fn(),
    archivedThreads: [] as ReadonlyArray<{
      id: ThreadId;
      title: string;
      projectId: ProjectId;
      archivedAt: DateTime.Utc;
      updatedAt: DateTime.Utc;
      lineage: { relationshipToParent: null };
    }>,
    connected: true,
    canRead: true,
    canOperate: true,
    navigation: { isFocused: () => false, addListener: () => () => {} },
    runInputs: [] as unknown[],
    selectedProjectKey: null as string | null,
    capabilities: {} as {
      automations?: boolean;
      automationRunHistory?: boolean;
      eventTriggers?: boolean;
      automationTriggerProjects?: boolean;
    },
    config: null as { environment: { capabilities: object; platform: object } } | null,
    thread: null as {
      id: ThreadId;
      title: string;
      projectId: ProjectId;
      modelSelection: ScheduledTask["modelSelection"];
    } | null,
  },
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: Children,
  TextInput: ({ accessibilityLabel }: { accessibilityLabel?: string }) => (
    <input aria-label={accessibilityLabel} />
  ),
  Pressable: ({ children, onPress }: { children?: ReactNode; onPress: () => void }) => (
    <button onClick={onPress}>{children}</button>
  ),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => mocks.navigation,
  useFocusEffect: () => {},
  usePreventRemove: () => {},
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@expo/ui/community/datetime-picker", () => ({ DateTimePicker: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: mocks.alert }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/EnvironmentMachineSymbol", () => ({
  EnvironmentMachineSymbol: () => null,
  ENVIRONMENT_MACHINE_SYMBOLS: {},
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    actions,
    onPressAction,
  }: {
    actions: readonly { id: string; title: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) =>
    actions.map(({ id, title }) => (
      <button key={id} onClick={() => onPressAction({ nativeEvent: { event: id } })}>
        Select {title}
      </button>
    )),
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/Sheet", () => ({ Sheet: Children }));
vi.mock("../../components/ui/FitSheet", () => ({ FitSheet: Children }));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsSection", () => ({
  SettingsSection: ({
    children,
    trailing,
    footer,
  }: {
    children?: ReactNode;
    trailing?: ReactNode;
    footer?: ReactNode;
  }) => (
    <>
      {trailing}
      {children}
      {footer}
    </>
  ),
}));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => null,
}));
vi.mock("./components/ScheduledTaskPromptField", () => ({ ScheduledTaskPromptField: () => null }));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => vi.fn(),
}));
vi.mock("../../state/threads", () => ({
  threadFamilies: {},
  environmentThreadShells: {
    quietThreadShellAtom: ({ threadId }: { threadId: ThreadId }) =>
      Atom.make(mocks.thread?.id === threadId ? mocks.thread : null),
  },
}));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: {
    threadLinkMetadata: (input: unknown) =>
      mocks.threadLinkMetadata(input) ?? Atom.make(AsyncResult.success({})),
  },
}));
vi.mock("../../lib/copyTextWithHaptic", () => ({ tryCopyTextWithHaptic: vi.fn() }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "new-rule" }));
vi.mock("../voice-input/useVoiceInputController", () => ({
  useVoiceInputController: () => ({ blocksSubmission: false }),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: ({
    options,
    onSelect,
  }: {
    options: readonly { value: string; label: string }[];
    onSelect: (value: string) => void;
  }) =>
    options.map(({ value, label }) => (
      <button key={value} onClick={() => onSelect(value)}>
        {label}
      </button>
    )),
}));
vi.mock("../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: ({
    accessibilityLabel,
    disabled,
    value,
    onValueChange,
  }: {
    accessibilityLabel?: string;
    disabled?: boolean;
    value: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <button disabled={disabled} onClick={() => onValueChange(!value)}>
      {accessibilityLabel === "Include forks and delegated threads"
        ? accessibilityLabel
        : "Toggle enabled"}
    </button>
  ),
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: Children }));
vi.mock("../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: <Item,>({
    data,
    renderItem,
  }: {
    data: readonly Item[];
    renderItem: (props: { item: Item; index: number }) => ReactNode;
  }) => data.map((item, index) => renderItem({ item, index })),
}));
vi.mock("expo-haptics", () => ({ selectionAsync: () => Promise.resolve() }));
vi.mock("../../components/ui/SelectionRow", () => ({
  SelectionRow: (props: { title: string; disabled?: boolean; onPress: () => void }) => {
    mocks.selection(props);
    return (
      <button disabled={props.disabled} onClick={props.onPress}>
        {props.title}
      </button>
    );
  },
}));
vi.mock("../../components/ui/useBarInset", () => ({ useSearchToolbarInset: () => 0 }));
vi.mock("../archive/useArchivedThreadSnapshots", () => ({
  useArchivedThreadSnapshots: (environmentIds: ReadonlyArray<EnvironmentId>) => {
    mocks.archive(environmentIds);
    return {
      snapshots: environmentIds.map((environmentId) => ({
        environmentId,
        snapshot: { threads: mocks.archivedThreads },
      })),
      error: null,
      isLoading: false,
      refresh: vi.fn(),
    };
  },
}));
vi.mock("../threads/NewTaskContextPickerScreens", () => ({
  BranchPickerScreen: ({ project }: { project: { workspaceRoot: string } | null }) => (
    <output>{project?.workspaceRoot}</output>
  ),
}));
vi.mock("../threads/ThreadSettingsSheet", () => ({}));
vi.mock("../../state/queries", () => ({
  useDebouncedValue: (query: string) => query,
  useThreadSearch: mocks.search,
  usePaginatedBranches: ({ cwd }: { cwd: string | null }) => ({
    refs: [],
    error: null,
    data: { cwd },
  }),
}));
vi.mock("../../state/entities", () => ({
  useProjects: () => [
    { environmentId: "environment", id: "project", title: "Project", workspaceRoot: "/stored" },
    { environmentId: "environment", id: "moved", title: "Moved project", workspaceRoot: "/live" },
    { environmentId: "target", id: "target-project", title: "Target project" },
  ],
  useServerConfigs: () => new Map(),
  useEnvironmentServerConfig: () => mocks.config,
  useThreadShell: () => mocks.thread,
  useVisibleThreadShells: () =>
    mocks.thread
      ? [
          {
            ...mocks.thread,
            environmentId: "environment",
            archivedAt: null,
            updatedAt: "",
            lineage: { relationshipToParent: null },
          },
        ]
      : [],
}));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: [
      {
        environmentId: "environment",
        label: "Environment",
        serverConfig: { environment: { capabilities: mocks.capabilities, platform: {} } },
      },
    ],
    availableTargets: [
      { environmentId: "environment", label: "Environment" },
      { environmentId: "target", label: "Target" },
    ],
    selectedProjectKey: mocks.selectedProjectKey,
    projectGroups: [
      {
        key: "selected-project",
        members: [{ project: { environmentId: "environment", id: "project" } }],
      },
    ],
  }),
}));
vi.mock("../../lib/modelOptions", () => ({
  buildModelOptions: () => [],
  resolveDefaultableModelSelection: () => null,
  resolveNewTaskModelSelection: () => null,
}));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: (_id: EnvironmentId, scope: string) =>
    scope === AuthOrchestrationReadScope ? mocks.canRead : mocks.canOperate,
  useEnvironmentScope: (_id: EnvironmentId, scope: string) =>
    scope === AuthOrchestrationReadScope ? mocks.canRead : mocks.canOperate,
  usePreparedConnection: () => ({ _tag: "None" }),
}));
vi.mock("../../state/presentation", () => {
  const presentation = () => ({
    connection: { phase: mocks.connected ? "connected" : "disconnected" },
    serverConfig: { environment: { capabilities: mocks.capabilities } },
  });
  return {
    environmentPresentations: { presentationAtom: () => Atom.make(presentation()) },
    useEnvironmentPresentation: () => ({ presentation: presentation() }),
  };
});
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    scheduledTasksLive: () => tasksAtom,
    scheduledTaskRuns: (target: { input: unknown }) => {
      mocks.runInputs.push(target.input);
      return runsAtom;
    },
    scheduledTaskWebhookDeliveries: () => deliveriesAtom,
    upsertScheduledTask: { permissionAtom: () => Atom.make(true) },
  },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.upsert }));

import { appAtomRegistry } from "../../state/atom-registry";
import {
  ScheduledTaskBranchPickerRouteScreen,
  ScheduledTaskEventThreadPickerRouteScreen,
  ScheduledTaskReviewThreadPickerRouteScreen,
} from "./ScheduledTaskPickerScreens";
import { editDraft, updateReviewSettings, type ReviewSettingsDraft } from "./scheduledTaskDraft";
import {
  scheduledTaskEditorSessionAtom,
  startScheduledTaskEditor,
  updateScheduledTaskEditor,
} from "./scheduled-task-editor-state";
import {
  SettingsScheduledTaskEditRouteScreen,
  SettingsScheduledTasksRouteScreen,
} from "./SettingsScheduledTasksRouteScreen";

let root: Root;
let container: HTMLDivElement;
const tasksAtom = Atom.make<AsyncResult.AsyncResult<ScheduledTaskListResult, never>>(
  AsyncResult.initial(),
).pipe(Atom.keepAlive);
const runsAtom = Atom.make(AsyncResult.success({ runs: [], hasMore: false }));
const deliveriesAtom = Atom.make(AsyncResult.success({ deliveries: [] }));

function deliverTask(task: ScheduledTask) {
  appAtomRegistry.set(tasksAtom, AsyncResult.success({ tasks: [task] }, { waiting: true }));
}

function deliveredTask() {
  return AsyncResult.getOrThrow(appAtomRegistry.get(tasksAtom)).tasks[0]!;
}
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.alert.mockReset();
  mocks.thread = null;
  mocks.connected = true;
  mocks.canRead = true;
  mocks.canOperate = true;
  mocks.selectedProjectKey = null;
  mocks.runInputs = [];
  mocks.search.mockReset();
  mocks.threadLinkMetadata.mockReset();
  mocks.archive.mockReset();
  mocks.archivedThreads = [];
  mocks.selection.mockReset();
  mocks.capabilities = {};
  mocks.config = null;
  mocks.upsert.mockReset();
  mocks.upsert.mockResolvedValue({ _tag: "Success" });
  const task: ScheduledTask = {
    id: ScheduledTaskId.make("task"),
    title: "Task",
    prompt: "Prompt",
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: "05:00" },
    projectId: ProjectId.make("project"),
    threadId: null,
    workspaceStrategy: { type: "root" },
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "model",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "mobile",
    createdAt: "2026-10-22T00:00:00.000Z",
    updatedAt: "2026-10-22T00:00:00.000Z",
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  };
  deliverTask(task);
  const draft = editDraft(task);
  startScheduledTaskEditor({
    environmentId: EnvironmentId.make("environment"),
    environmentLabel: "Environment",
    draft: { ...draft, schedule: { ...draft.schedule, intervalMinutes: "60" } },
  });
  act(() =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SettingsScheduledTaskEditRouteScreen />
      </RegistryContext.Provider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  appAtomRegistry.set(scheduledTaskEditorSessionAtom, null);
});
function button(label: string) {
  const element = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === label,
  );
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
}
function lastButton(label: string) {
  const element = Array.from(container.querySelectorAll("button"))
    .filter((button) => button.textContent === label)
    .at(-1);
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
}
function editEventTask(schedule: ScheduledTask["schedule"]) {
  const editor = appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current;
  if (!editor?.draft.task) throw new Error("Missing task editor");
  const task = { ...editor.draft.task, schedule };
  deliverTask(task);
  startScheduledTaskEditor({ ...editor, draft: editDraft(task) });
}
function bindExistingThread(projectId: ProjectId) {
  const editor = appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current;
  if (!editor?.draft.task) throw new Error("Missing task editor");
  const task = {
    ...editor.draft.task,
    threadId: ThreadId.make("bound"),
    threadMode: "fresh_session" as const,
  };
  mocks.thread = {
    id: task.threadId,
    title: "Bound thread",
    projectId,
    modelSelection: task.modelSelection,
  };
  deliverTask(task);
  startScheduledTaskEditor({ ...editor, draft: editDraft(task) });
}

it("uses the moved thread's live checkout when listing base branches", () => {
  act(() => {
    bindExistingThread(ProjectId.make("moved"));
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ScheduledTaskBranchPickerRouteScreen />
      </RegistryContext.Provider>,
    );
  });
  expect(container.querySelector("output")?.textContent).toBe("/live");
});

it("sends a destination reset when switching back to the stored project", async () => {
  act(() => bindExistingThread(ProjectId.make("moved")));
  await act(async () => {
    button("Select Project").click();
    button("Save changes").click();
  });
  expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
    environmentId: "environment",
    input: expect.objectContaining({
      projectId: "project",
      threadId: null,
      detachFromThread: true,
    }),
  });
});

describe("run history", () => {
  function renderTaskList() {
    act(() =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <SettingsScheduledTasksRouteScreen />
        </RegistryContext.Provider>,
      ),
    );
  }

  it("opens per-task history on servers that cannot list all automation runs", () => {
    mocks.capabilities = { automations: true };
    renderTaskList();
    expect(() => button("Run history")).toThrow();
    act(() => button("Select Run history").click());
    expect(container.textContent).toContain("No runs yet.");
    expect(new Set(mocks.runInputs.map((input) => JSON.stringify(input)))).toEqual(
      new Set([JSON.stringify({ id: "task" })]),
    );
  });

  it("opens the environment's history for all automations from the section", () => {
    mocks.capabilities = { automations: true, automationRunHistory: true };
    mocks.selectedProjectKey = "selected-project";
    renderTaskList();
    expect(mocks.runInputs).toEqual([]);
    act(() => button("Run history").click());
    expect(container.textContent).toContain("Shows runs from every project on this environment.");
    expect(new Set(mocks.runInputs.map((input) => JSON.stringify(input)))).toEqual(
      new Set([JSON.stringify({})]),
    );
  });

  it("leaves an agent's wake out of the task list", () => {
    mocks.capabilities = { automations: true };
    deliverTask({ ...deliveredTask(), wake: true });
    renderTaskList();
    expect(container.textContent).toContain("No automations yet.");
  });

  it("closes and forgets the sheet when the environment loses run history", () => {
    mocks.capabilities = { automations: true, automationRunHistory: true };
    renderTaskList();
    act(() => button("Run history").click());
    expect(container.textContent).toContain("No runs yet.");
    mocks.capabilities = {};
    renderTaskList();
    expect(container.textContent).not.toContain("No runs yet.");
    mocks.capabilities = { automations: true, automationRunHistory: true };
    renderTaskList();
    expect(container.textContent).not.toContain("No runs yet.");
  });
});

describe("webhook deliveries", () => {
  function renderWebhookTaskList() {
    deliverTask({ ...deliveredTask(), schedule: { type: "webhook", signature: null } });
    act(() =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <SettingsScheduledTasksRouteScreen />
        </RegistryContext.Provider>,
      ),
    );
  }

  it("opens from a webhook task's menu and closes when the task is deleted", () => {
    renderWebhookTaskList();
    expect(container.textContent).not.toContain("Select Run now");
    act(() => button("Select Deliveries").click());
    expect(container.textContent).toContain("No requests yet.");

    act(() => appAtomRegistry.set(tasksAtom, AsyncResult.success({ tasks: [] })));
    expect(container.textContent).not.toContain("No requests yet.");
  });

  it("closes when the task stops being a webhook task", () => {
    renderWebhookTaskList();
    act(() => button("Select Deliveries").click());
    const webhook = deliveredTask();
    act(() =>
      deliverTask({ ...deliveredTask(), schedule: { type: "fixed_time", timeOfDay: "05:00" } }),
    );
    expect(container.textContent).not.toContain("No requests yet.");
    act(() => deliverTask(webhook));
    expect(container.textContent).not.toContain("No requests yet.");
  });

  it("does not open without operate access", () => {
    mocks.canOperate = false;
    renderWebhookTaskList();
    act(() => button("Select Deliveries").click());
    expect(container.textContent).not.toContain("No requests yet.");
  });

  it("closes when the webhook task moves outside the selected project", () => {
    mocks.selectedProjectKey = "selected-project";
    renderWebhookTaskList();
    act(() => button("Select Deliveries").click());
    expect(container.textContent).toContain("No requests yet.");
    const webhook = deliveredTask();
    act(() => deliverTask({ ...webhook, projectId: ProjectId.make("moved") }));
    expect(container.textContent).toContain("No automations in this project.");
    expect(container.textContent).not.toContain("No requests yet.");
    act(() => deliverTask(webhook));
    expect(container.textContent).not.toContain("No requests yet.");
  });
});

describe("scheduled task batched edits", () => {
  it("submits the selected interval when saved before React commits", async () => {
    await act(async () => {
      button("Interval").click();
      button("Save changes").click();
    });
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({
        id: "task",
        requireExisting: true,
        schedule: { type: "interval", everyMs: 3_600_000 },
      }),
    });
  });
  it("retains the interval when enabled changes before React commits", async () => {
    act(() => {
      button("Interval").click();
      button("Toggle enabled").click();
    });
    expect(appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current?.draft.schedule.mode).toBe(
      "interval",
    );
    await act(async () => button("Save changes").click());
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({
        id: "task",
        requireExisting: true,
        enabled: false,
        schedule: { type: "interval", everyMs: 3_600_000 },
      }),
    });
  });
  it("keeps every webhook filter added before React commits", () => {
    act(() => button("On webhook").click());
    act(() => {
      button("Add filter").click();
      button("Add filter").click();
    });
    expect(
      appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current?.draft.schedule.filters,
    ).toHaveLength(2);
  });
  it("keeps the target project when an old picker fires after changing environments", () => {
    const editor = appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current;
    if (!editor) throw new Error("Missing editor");
    act(() => startScheduledTaskEditor({ ...editor, draft: { ...editor.draft, task: null } }));
    act(() => {
      button("Select Target").click();
      button("Interval").click();
      button("Select Project").click();
    });
    expect(appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current).toMatchObject({
      environmentId: "target",
      draft: { projectId: "target-project", schedule: { mode: "interval" } },
    });
  });
});

describe("event trigger creation", () => {
  function startNewTask(capabilities: typeof mocks.capabilities = { eventTriggers: true }) {
    const editor = appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current;
    if (!editor) throw new Error("Missing editor");
    mocks.capabilities = capabilities;
    mocks.config = { environment: { capabilities: mocks.capabilities, platform: {} } };
    act(() => startScheduledTaskEditor({ ...editor, draft: { ...editor.draft, task: null } }));
  }

  it("creates a trigger that follows the run project and the chosen kind", async () => {
    startNewTask();
    act(() => button("Select Event").click());
    act(() => lastButton("Select When a thread settles").click());
    act(() => button("Select Moved project").click());
    await act(async () => button("Create automation").click());
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({
        projectId: "moved",
        schedule: { type: "event", event: "thread_settled", projectId: "moved" },
      }),
    });
    expect(mocks.upsert.mock.calls[0]?.[0].input).not.toHaveProperty("id");
  });

  it("offers Event only where the environment runs event triggers", async () => {
    const editor = appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current;
    if (!editor) throw new Error("Missing editor");
    act(() => startScheduledTaskEditor({ ...editor, draft: { ...editor.draft, task: null } }));
    const offersEvent = () =>
      Array.from(container.querySelectorAll("button")).some(
        (element) => element.textContent === "Event" || element.textContent === "Select Event",
      );
    expect(offersEvent()).toBe(false);
    startNewTask();
    expect(offersEvent()).toBe(true);
    act(() => button("Select Event").click());
    mocks.capabilities = {};
    await act(async () => button("Create automation").click());
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledWith(
      "Event triggers are not available here",
      expect.any(String),
    );
  });

  it("keeps trigger references cleared when an old menu fires after changing environments", () => {
    startNewTask();
    act(() => button("Select Event").click());
    act(() => lastButton("Select All projects").click());
    act(() => {
      button("Select Target").click();
      lastButton("Select Moved project").click();
    });
    expect(appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current).toMatchObject({
      environmentId: "target",
      draft: {
        schedule: {
          mode: "event",
          event: { followsRunProject: true, projectIds: [], threadIds: [] },
        },
      },
    });
  });

  it("lists trigger threads in the bound thread's current project", () => {
    act(() => bindExistingThread(ProjectId.make("project")));
    startNewTask();
    act(() => button("Select Event").click());
    expect(appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current?.draft.projectId).toBe(
      "project",
    );
    if (mocks.thread === null) throw new Error("Missing bound thread");
    mocks.thread = { ...mocks.thread, projectId: ProjectId.make("moved") };
    act(() =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <ScheduledTaskEventThreadPickerRouteScreen />
        </RegistryContext.Provider>,
      ),
    );
    expect(mocks.search).toHaveBeenLastCalledWith(["environment"], "", {
      titlesOnly: true,
      projectIds: ["moved"],
    });
    expect(container.textContent).toContain("Bound thread");
  });

  it("uses the new run project when a trigger project is selected before React commits", async () => {
    startNewTask({ eventTriggers: true, automationTriggerProjects: true });
    act(() => button("Select Event").click());
    act(() => {
      button("Select Moved project").click();
      lastButton("Select Project").click();
    });
    await act(async () => button("Create automation").click());
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({
        projectId: "moved",
        schedule: {
          type: "event",
          event: "run_ended",
          projectId: "moved",
          projectIds: ["moved", "project"],
        },
      }),
    });
  });

  it("refuses multiple trigger projects when the environment loses support before save", async () => {
    startNewTask({ eventTriggers: true, automationTriggerProjects: true });
    act(() => button("Select Event").click());
    act(() => lastButton("Select Moved project").click());
    expect(
      appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current?.draft.schedule.event
        ?.projectIds,
    ).toEqual(["project", "moved"]);
    mocks.capabilities = { eventTriggers: true };
    await act(async () => button("Create automation").click());
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledWith("One trigger project only", expect.any(String));
  });
});

describe("event trigger editing", () => {
  it("saves an untouched event trigger as stored", async () => {
    const schedule = {
      type: "event" as const,
      event: "run_ended" as const,
      projectIds: [ProjectId.make("project-gone")],
      cooldownSeconds: 30,
    };
    act(() => editEventTask(schedule));
    expect(container.textContent).not.toContain("on the web");
    expect(container.textContent).not.toContain("Select When a thread settles");
    expect(container.textContent).toContain("project-gone (unavailable)");
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({ projectId: "project", schedule }),
    });
  });

  it("offers a turn count only on a turn-end trigger", () => {
    const everyField = () => container.querySelector('input[aria-label="Every (turns)"]');
    act(() => editEventTask({ type: "event", event: "run_ended", everyTurns: 5 }));
    expect(everyField()).not.toBeNull();
    act(() => editEventTask({ type: "event", event: "thread_created" }));
    expect(everyField()).toBeNull();
  });

  it("changes the trigger project without moving where the task runs", async () => {
    act(() =>
      editEventTask({ type: "event", event: "run_ended", projectId: ProjectId.make("project") }),
    );
    act(() => lastButton("Select Moved project").click());
    await act(async () => button("Save changes").click());
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({
        projectId: "project",
        schedule: { type: "event", event: "run_ended", projectId: "moved" },
      }),
    });
  });

  it("refuses to save a trigger with no projects selected", async () => {
    act(() => editEventTask({ type: "event", event: "thread_created" }));
    act(() => lastButton("Select All projects").click());
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledWith(
      "Invalid event trigger",
      "Choose at least one trigger project, or All projects.",
    );
  });

  it("keeps a watched thread visible and refuses a project change that would exclude it", async () => {
    const threadId = ThreadId.make("watched-thread");
    mocks.thread = {
      id: threadId,
      title: "Watched thread",
      projectId: ProjectId.make("project"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
    };
    act(() =>
      editEventTask({
        type: "event",
        event: "run_ended",
        projectId: ProjectId.make("project"),
        threadIds: [threadId],
      }),
    );
    act(() => lastButton("Select Moved project").click());
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Watched thread");
    expect(container.textContent).toMatch(/outside the selected projects/i);
    act(() => button("Include forks and delegated threads").click());
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({
        schedule: {
          type: "event",
          event: "run_ended",
          projectId: "moved",
          threadIds: [threadId],
          includeDescendants: true,
        },
      }),
    });
  });

  it.each(["canOperate", "canRead", "connected"] as const)(
    "rejects a pending picker tap when %s changes",
    (access) => {
      const threadId = ThreadId.make("watched-thread");
      mocks.thread = {
        id: threadId,
        title: "Watched thread",
        projectId: ProjectId.make("project"),
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
      };
      const renderPicker = () =>
        root.render(
          <RegistryContext.Provider value={appAtomRegistry}>
            <ScheduledTaskEventThreadPickerRouteScreen />
          </RegistryContext.Provider>,
        );
      act(() => {
        editEventTask({ type: "event", event: "run_ended", threadIds: [threadId] });
        renderPicker();
      });
      const selected = mocks.selection.mock.lastCall?.[0];
      expect(selected?.disabled).not.toBe(true);
      expect(mocks.search.mock.lastCall?.[0]).toEqual(["environment"]);
      expect(mocks.archive).toHaveBeenLastCalledWith([]);
      mocks[access] = false;
      act(() => selected.onPress());
      expect(
        appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current?.draft.schedule.event
          ?.threadIds,
      ).toEqual([threadId]);
      act(renderPicker);
      if (access === "canOperate") expect(button("Watched thread").disabled).toBe(true);
      else expect(mocks.search.mock.lastCall?.[0]).toEqual([]);
    },
  );
});

describe("turn-end conditions and the triggering thread", () => {
  const field = (label: string) => container.querySelector(`input[aria-label="${label}"]`);
  function offerThreadModes() {
    mocks.config = {
      environment: { capabilities: { scheduledTaskThreadModes: true }, platform: {} },
    };
  }

  it("offers the context and tool conditions only on a turn-end trigger", () => {
    act(() => editEventTask({ type: "event", event: "run_ended" }));
    expect(field("At context (% used)")).not.toBeNull();
    expect(field("Skip if this tool was used")).not.toBeNull();
    act(() => editEventTask({ type: "event", event: "thread_settled" }));
    expect(field("At context (% used)")).toBeNull();
    expect(field("Skip if this tool was used")).toBeNull();
  });

  it("saves an untouched trigger with its turn-end conditions", async () => {
    const schedule = {
      type: "event" as const,
      event: "run_ended" as const,
      contextPercent: 80,
      unlessToolUsed: "question_ask",
    };
    act(() => editEventTask(schedule));
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({ schedule }),
    });
  });

  it("offers the triggering thread only to an event trigger", () => {
    offerThreadModes();
    act(() => editEventTask({ type: "event", event: "run_ended" }));
    expect(() => button("Select The thread that triggered the run")).not.toThrow();
    act(() => editEventTask({ type: "fixed_time", timeOfDay: "05:00" }));
    expect(() => button("Select The thread that triggered the run")).toThrow();
  });

  it("hides the new thread's settings and saves the triggering thread as the destination", async () => {
    offerThreadModes();
    act(() => editEventTask({ type: "event", event: "run_ended" }));
    const projectRows = () =>
      Array.from(container.querySelectorAll("button")).filter(
        (element) => element.textContent === "Select Moved project",
      ).length;
    expect(container.textContent).toContain("Select New worktree");
    expect(container.textContent).toContain("Model");
    expect(projectRows()).toBe(2);
    act(() => button("Select The thread that triggered the run").click());
    expect(container.textContent).toContain("queues its prompt in the thread whose event");
    expect(container.textContent).not.toContain("Select New worktree");
    expect(container.textContent).not.toContain("Model");
    expect(projectRows()).toBe(1);
    act(() =>
      updateScheduledTaskEditor(
        (current) =>
          current && {
            ...current,
            draft: { ...current.draft, workspace: "existing_worktree", checkoutPath: "" },
          },
        null,
      ),
    );
    await act(async () => button("Save changes").click());
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({
        threadMode: "triggering_thread",
        workspaceStrategy: { type: "root" },
      }),
    });
    act(() => button("Select New thread each run").click());
    expect(projectRows()).toBe(2);
  });

  it("refuses the triggering thread on a trigger that is not an event", async () => {
    offerThreadModes();
    act(() =>
      updateScheduledTaskEditor(
        (current) =>
          current && { ...current, draft: { ...current.draft, threadMode: "triggering_thread" } },
        null,
      ),
    );
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledWith(
      "Choose another destination",
      "Only an event trigger can run in the thread that triggered it.",
    );
  });
});

describe("automation limits", () => {
  const stored: ScheduledTaskGrant = {
    notify: false,
    subagents: { max: 2, models: [{ instanceId: ProviderInstanceId.make("codex"), model: "m" }] },
    budget: { maxCostUsd: 1.5 },
    maxRunsPerHour: 6,
  };
  function editWithLimits(grant: ScheduledTaskGrant) {
    mocks.capabilities = { automations: true };
    mocks.config = { environment: { capabilities: mocks.capabilities, platform: {} } };
    const editor = appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current;
    if (!editor?.draft.task) throw new Error("Missing task editor");
    const task = { ...editor.draft.task, grant };
    deliverTask(task);
    startScheduledTaskEditor({ ...editor, draft: editDraft(task) });
  }
  function setLimit(field: "maxCostUsd" | "maxRunsPerHour", value: string) {
    updateScheduledTaskEditor(
      (current) =>
        current && {
          ...current,
          draft: { ...current.draft, limits: { ...current.draft.limits, [field]: value } },
        },
      null,
    );
  }

  it("shows limits only where the environment offers them", () => {
    expect(container.textContent).not.toContain("Runs per hour");
    act(() => editWithLimits(stored));
    expect(container.textContent).toContain("Runs per hour (1–120)");
    expect(container.textContent).toContain("Subagents may use codex/m");
  });

  it("leaves limits changed elsewhere alone when saving an unrelated edit", async () => {
    act(() => editWithLimits(stored));
    act(() => {
      deliverTask({ ...deliveredTask(), grant: { ...stored, maxRunsPerHour: 30 } });
      button("Toggle enabled").click();
    });
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).toHaveBeenCalledOnce();
    expect(mocks.upsert.mock.lastCall?.[0].input).not.toHaveProperty("grant");
  });

  it("preserves a grant update delivered between rendering and saving", async () => {
    act(() => editWithLimits(stored));
    act(() => setLimit("maxCostUsd", "2"));
    await act(async () => {
      deliverTask({ ...deliveredTask(), grant: { ...stored, maxRunsPerHour: 30 } });
      button("Save changes").click();
    });
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.upsert.mock.lastCall?.[0].input.grant).toEqual({
      ...stored,
      budget: { maxCostUsd: 2 },
      maxRunsPerHour: 30,
    });
  });

  it("refuses invalid limits before sending", async () => {
    act(() => editWithLimits(stored));
    act(() => setLimit("maxRunsPerHour", "0"));
    expect(container.textContent).toContain("Runs per hour must be a whole number from 1 to 120");
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledWith(
      "Invalid limits",
      "Runs per hour must be a whole number from 1 to 120, or blank.",
    );
  });

  it("refuses edited limits once the environment no longer offers them", async () => {
    act(() => editWithLimits(stored));
    act(() => setLimit("maxCostUsd", "2"));
    mocks.capabilities = {};
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledWith("Limits are not available here", expect.any(String));
  });

  it("does not overwrite limits after the task becomes a review automation", async () => {
    act(() => editWithLimits(stored));
    act(() => setLimit("maxCostUsd", "2"));
    await act(async () => {
      deliverTask({
        ...deliveredTask(),
        agent: {
          type: "review",
          kind: "standards",
          rules: [{ id: "sample", title: "Sample rule", instructions: "Review the result" }],
          targets: DEFAULT_REVIEW_TARGETS,
          delivery: "alerts",
        },
      });
      button("Save changes").click();
    });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("waits for delivered task details before writing edited limits", async () => {
    act(() => editWithLimits(stored));
    act(() => setLimit("maxCostUsd", "2"));
    await act(async () => {
      appAtomRegistry.set(tasksAtom, AsyncResult.initial(true));
      button("Save changes").click();
    });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});

describe("review settings", () => {
  const agent: ScheduledTaskReviewAgent = {
    type: "review",
    kind: "standards",
    rules: [{ id: "rule-a", title: "Sample rule", instructions: "Check the sample" }],
    targets: DEFAULT_REVIEW_TARGETS,
    delivery: "thread-or-alert",
  };
  function editReview(review: ScheduledTaskReviewAgent, schedule?: ScheduledTask["schedule"]) {
    mocks.capabilities = { automations: true };
    mocks.config = { environment: { capabilities: mocks.capabilities, platform: {} } };
    const editor = appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current;
    if (!editor?.draft.task) throw new Error("Missing task editor");
    const task = { ...editor.draft.task, agent: review, ...(schedule ? { schedule } : {}) };
    deliverTask(task);
    startScheduledTaskEditor({ ...editor, draft: editDraft(task) });
  }
  function setReview(update: (review: ReviewSettingsDraft) => ReviewSettingsDraft) {
    updateScheduledTaskEditor(
      (current) => current && { ...current, draft: updateReviewSettings(current.draft, update) },
      null,
    );
  }
  const alerts = (review: ReviewSettingsDraft) => ({ ...review, delivery: "alerts" as const });

  it("saves an untouched review without an agent or grant", async () => {
    expect(container.textContent).toContain("Each run starts a new thread.");
    act(() => editReview(agent));
    expect(container.textContent).toContain("Tell the thread");
    expect(container.textContent).not.toContain("Each run starts a new thread.");
    expect(container.textContent).not.toContain("Runs go to");
    act(() => button("Toggle enabled").click());
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).toHaveBeenCalledOnce();
    expect(mocks.upsert.mock.lastCall?.[0].input).not.toHaveProperty("agent");
    expect(mocks.upsert.mock.lastCall?.[0].input).not.toHaveProperty("grant");
  });

  it("applies an edit over review settings delivered since the form opened", async () => {
    act(() => editReview(agent));
    act(() => setReview(alerts));
    const live: ScheduledTaskReviewAgent = {
      ...agent,
      rules: [...agent.rules, { id: "rule-b", title: "Other rule", instructions: "Check more" }],
      instructionFiles: ["~/sample.md"],
    };
    await act(async () => {
      deliverTask({ ...deliveredTask(), agent: live });
      button("Save changes").click();
    });
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.upsert.mock.lastCall?.[0].input.agent).toEqual({ ...live, delivery: "alerts" });
  });

  const unsavable: ReadonlyArray<
    readonly [string, () => AsyncResult.AsyncResult<ScheduledTaskListResult, never>]
  > = [
    ["the task is still loading", () => AsyncResult.initial(true)],
    ["the task was deleted", () => AsyncResult.success({ tasks: [] }, { waiting: true })],
    [
      "the task became an ordinary automation",
      () =>
        AsyncResult.success({ tasks: [{ ...deliveredTask(), agent: { type: "turn" as const } }] }),
    ],
    [
      "the review kind changed",
      () =>
        AsyncResult.success(
          { tasks: [{ ...deliveredTask(), agent: { ...agent, kind: "context-review" } }] },
          { waiting: true },
        ),
    ],
  ];
  it.each(unsavable)("refuses edited review settings when %s", async (_case, result) => {
    act(() => editReview(agent));
    act(() => setReview(alerts));
    await act(async () => {
      appAtomRegistry.set(tasksAtom, result());
      button("Save changes").click();
    });
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledOnce();
  });

  it.each(["capabilities", "connected"] as const)(
    "refuses edited review settings when the environment loses %s",
    async (loss) => {
      act(() => editReview(agent));
      act(() => setReview(alerts));
      if (loss === "capabilities") mocks.capabilities = {};
      else mocks.connected = false;
      await act(async () => button("Save changes").click());
      expect(mocks.upsert).not.toHaveBeenCalled();
      expect(mocks.alert).toHaveBeenCalledWith(
        "Review settings are not available here",
        expect.any(String),
      );
    },
  );

  it("refuses a relative instruction path before sending", async () => {
    act(() => editReview(agent));
    act(() => setReview((review) => ({ ...review, instructionFiles: "docs/standards.md" })));
    expect(container.textContent).toContain("Use an absolute or ~/ path");
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledWith(
      "Invalid review settings",
      "Use an absolute or ~/ path for instruction file docs/standards.md.",
    );
  });

  it("does not save review edits from a read-only connection", async () => {
    act(() => editReview(agent));
    act(() => setReview(alerts));
    mocks.canOperate = false;
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("labels context review delivery and thread-event targets", () => {
    act(() =>
      editReview(
        { ...agent, kind: "context-review" },
        { type: "event", event: "run_ended", projectId: ProjectId.make("project") },
      ),
    );
    expect(container.textContent).toContain("Context use");
    expect(container.textContent).toContain("Propose in Workspace");
    expect(container.textContent).toContain("Each triggered run reviews the thread that fired it");
    expect(container.textContent).toContain("selected threads can also limit where findings go");
    expect(container.textContent).not.toContain("Runs per hour");
    expect(container.textContent).not.toContain("Each run starts a new thread.");
  });

  it("adds a review target from the task's project", () => {
    mocks.thread = {
      id: ThreadId.make("review-thread"),
      title: "Sample thread",
      projectId: ProjectId.make("project"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
    };
    act(() => {
      editReview(agent);
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <ScheduledTaskReviewThreadPickerRouteScreen />
        </RegistryContext.Provider>,
      );
    });
    expect(mocks.search.mock.lastCall?.[2]).toEqual({ titlesOnly: true, projectIds: ["project"] });
    act(() => button("Sample thread").click());
    expect(
      appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current?.draft.review?.threadIds,
    ).toEqual(["review-thread"]);
  });

  it("adds an archived review target from the task's project", () => {
    const archivedThread = {
      id: ThreadId.make("archived-review-thread"),
      title: "Archived checklist",
      projectId: ProjectId.make("project"),
      archivedAt: DateTime.makeUnsafe("2026-10-21T00:00:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-10-21T00:00:00.000Z"),
      lineage: { relationshipToParent: null },
    };
    mocks.archivedThreads = [
      archivedThread,
      {
        ...archivedThread,
        id: ThreadId.make("other-archive"),
        title: "Other archive",
        projectId: ProjectId.make("moved"),
      },
    ];
    act(() => {
      editReview({ ...agent, targets: { ...agent.targets, state: "closed" } });
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <ScheduledTaskReviewThreadPickerRouteScreen />
        </RegistryContext.Provider>,
      );
    });
    expect(mocks.archive).toHaveBeenLastCalledWith(["environment"]);
    expect(container.textContent).not.toContain("Other archive");
    expect(mocks.selection).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Archived checklist", subtitle: "Project · Archived" }),
    );
    act(() => button("Archived checklist").click());
    expect(
      appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current?.draft.review?.threadIds,
    ).toEqual(["archived-review-thread"]);
    act(() =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <SettingsScheduledTaskEditRouteScreen />
        </RegistryContext.Provider>,
      ),
    );
    expect(container.textContent).toContain("Archived checklist");
  });

  it("adds a rule with a fresh id", () => {
    act(() => editReview(agent));
    act(() => button("Add rule").click());
    expect(
      appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current?.draft.review?.rules,
    ).toEqual([...agent.rules, { id: "new-rule", title: "", instructions: "" }]);
    expect(container.querySelector('[aria-label="Rule 1 title"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Rule 2 instructions"]')).not.toBeNull();
  });

  it("explains why an older environment cannot edit review settings", () => {
    act(() => editReview(agent));
    mocks.capabilities = {};
    mocks.config = { environment: { capabilities: {}, platform: {} } };
    act(() => setReview((review) => review));
    expect(container.textContent).toContain("Update it to edit review settings here.");
    expect(container.textContent).not.toContain("Select Store findings only");
  });

  describe("creating a review", () => {
    function startNewTask(capabilities: typeof mocks.capabilities = { automations: true }) {
      const editor = appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current;
      if (!editor) throw new Error("Missing editor");
      mocks.capabilities = capabilities;
      mocks.config = { environment: { capabilities: mocks.capabilities, platform: {} } };
      act(() => startScheduledTaskEditor({ ...editor, draft: { ...editor.draft, task: null } }));
    }
    const fillRule = (review: ReviewSettingsDraft) => ({
      ...review,
      rules: [{ id: "new-rule", title: "Sample rule", instructions: "Check the sample" }],
    });
    const offersAgentChoice = () =>
      Array.from(container.querySelectorAll("button")).some(
        (element) => element.textContent === "Select Reviews threads",
      );

    it("creates a paused context review in the project checkout with no thread", async () => {
      startNewTask();
      act(() => button("Select Reviews threads").click());
      act(() => button("Toggle enabled").click());
      act(() => button("Select Context use").click());
      expect(button("Toggle enabled").disabled).toBe(true);
      act(() => {
        setReview(fillRule);
        updateScheduledTaskEditor(
          (current) => current && { ...current, draft: { ...current.draft, prompt: "" } },
          null,
        );
      });
      expect(container.textContent).not.toContain("Select Project checkout");
      expect(container.textContent).not.toContain("Runs per hour");
      await act(async () => button("Create automation").click());
      expect(mocks.alert).not.toHaveBeenCalled();
      const input = mocks.upsert.mock.lastCall?.[0].input;
      expect(input).toMatchObject({
        prompt: "Read-only review",
        enabled: false,
        threadId: null,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: "codex", model: "model" },
        agent: {
          type: "review",
          kind: "context-review",
          rules: [{ id: "new-rule", title: "Sample rule", instructions: "Check the sample" }],
          targets: DEFAULT_REVIEW_TARGETS,
          delivery: "thread-or-alert",
        },
      });
      expect(input).not.toHaveProperty("id");
      expect(input).not.toHaveProperty("grant");
    });

    it("offers no agent choice where the environment lacks automations", () => {
      startNewTask({});
      expect(offersAgentChoice()).toBe(false);
    });

    it("keeps a saved review's kind with no agent choice", () => {
      act(() => editReview(agent));
      expect(container.textContent).toContain("Standards");
      expect(offersAgentChoice()).toBe(false);
      expect(container.textContent).not.toContain("Select Context use");
    });

    it("refuses a review whose first rule is still blank", async () => {
      startNewTask();
      act(() => button("Select Reviews threads").click());
      await act(async () => button("Create automation").click());
      expect(mocks.upsert).not.toHaveBeenCalled();
      expect(mocks.alert).toHaveBeenCalledWith(
        "Invalid review settings",
        "Rule 1 needs a title.\nRule 1 needs instructions.",
      );
    });

    it.each(["capabilities", "connected", "operate access"] as const)(
      "refuses a new review when the environment loses %s before save",
      async (loss) => {
        startNewTask();
        act(() => button("Select Reviews threads").click());
        act(() => setReview(fillRule));
        if (loss === "capabilities") mocks.capabilities = {};
        else if (loss === "connected") mocks.connected = false;
        else mocks.canOperate = false;
        await act(async () => button("Create automation").click());
        expect(mocks.upsert).not.toHaveBeenCalled();
        if (loss !== "operate access")
          expect(mocks.alert).toHaveBeenCalledWith(
            "Review automations are not available here",
            expect.any(String),
          );
      },
    );

    it("saves an ordinary task again after switching back to an agent", async () => {
      startNewTask();
      act(() => button("Select Reviews threads").click());
      act(() => setReview(fillRule));
      act(() => button("Select Runs an agent").click());
      expect(container.textContent).toContain("Select Project checkout");
      await act(async () => button("Create automation").click());
      expect(mocks.alert).not.toHaveBeenCalled();
      const input = mocks.upsert.mock.lastCall?.[0].input;
      expect(input).toMatchObject({ prompt: "Prompt", enabled: false });
      expect(input).not.toHaveProperty("agent");
    });

    it("clears review threads and drops old review menus when changing environments", () => {
      startNewTask();
      act(() => button("Select Reviews threads").click());
      act(() => setReview((review) => ({ ...review, threadIds: [ThreadId.make("thread-a")] })));
      act(() => {
        button("Select Target").click();
        lastButton("Select Context use").click();
        lastButton("Select Store findings only").click();
      });
      expect(appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current).toMatchObject({
        environmentId: "target",
        draft: {
          projectId: "target-project",
          workspace: "root",
          enabled: false,
          review: { saved: { kind: "standards" }, threadIds: [], delivery: "thread-or-alert" },
        },
      });
    });

    it("keeps a selected target visible and blocks a new review after moving projects", async () => {
      const threadId = ThreadId.make("review-target");
      mocks.thread = {
        id: threadId,
        title: "Review target",
        projectId: ProjectId.make("project"),
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
      };
      startNewTask();
      act(() => button("Select Reviews threads").click());
      act(() => setReview((review) => ({ ...fillRule(review), threadIds: [threadId] })));
      act(() => button("Select Moved project").click());
      expect(container.textContent).toContain("Outside this automation's project");
      await act(async () => button("Create automation").click());
      expect(mocks.upsert).not.toHaveBeenCalled();
      expect(mocks.alert).toHaveBeenCalledWith("Review targets unavailable", expect.any(String));
    });

    it("uses a constant prompt when a new review has a webhook schedule", async () => {
      startNewTask();
      act(() => {
        updateScheduledTaskEditor(
          (current) => current && { ...current, draft: { ...current.draft, prompt: "" } },
          null,
        );
      });
      act(() => button("On webhook").click());
      act(() => button("Select Reviews threads").click());
      act(() => setReview(fillRule));
      await act(async () => button("Create automation").click());
      expect(mocks.alert).not.toHaveBeenCalled();
      expect(mocks.upsert.mock.lastCall?.[0].input).toMatchObject({
        prompt: "Read-only review",
        schedule: { type: "webhook" },
        agent: { type: "review" },
      });
    });

    it("keeps the default webhook prompt when switching a review back to an agent", async () => {
      startNewTask();
      act(() => {
        updateScheduledTaskEditor(
          (current) => current && { ...current, draft: { ...current.draft, prompt: "" } },
          null,
        );
      });
      act(() => button("Select Reviews threads").click());
      act(() => button("On webhook").click());
      act(() => button("Select Runs an agent").click());
      await act(async () => button("Create automation").click());
      expect(mocks.alert).not.toHaveBeenCalled();
      const input = mocks.upsert.mock.lastCall?.[0].input;
      expect(input).toMatchObject({
        prompt: DEFAULT_WEBHOOK_PROMPT,
        schedule: { type: "webhook" },
      });
      expect(input).not.toHaveProperty("agent");
    });

    it("saves an older review target after the picker releases its search result", async () => {
      const threadId = ThreadId.make("older-target");
      const projectId = ProjectId.make("project");
      mocks.thread = {
        id: threadId,
        title: "Older target",
        projectId,
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
      };
      startNewTask();
      act(() => button("Select Reviews threads").click());
      act(() => setReview(fillRule));
      act(() =>
        root.render(
          <RegistryContext.Provider value={appAtomRegistry}>
            <ScheduledTaskReviewThreadPickerRouteScreen />
          </RegistryContext.Provider>,
        ),
      );
      act(() => button("Older target").click());
      mocks.thread = null;
      mocks.threadLinkMetadata.mockReturnValue(
        Atom.make(AsyncResult.success({ [threadId]: { title: "Older target", projectId } })),
      );
      act(() =>
        root.render(
          <RegistryContext.Provider value={appAtomRegistry}>
            <SettingsScheduledTaskEditRouteScreen />
          </RegistryContext.Provider>,
        ),
      );
      await act(async () => button("Create automation").click());
      expect(mocks.alert).not.toHaveBeenCalled();
      expect(mocks.threadLinkMetadata).toHaveBeenLastCalledWith({
        environmentId: "environment",
        input: { threadIds: [threadId] },
      });
      expect(mocks.upsert.mock.lastCall?.[0].input).toMatchObject({
        agent: { targets: { threadIds: [threadId] } },
      });
    });
  });
});
