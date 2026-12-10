import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ScheduledTaskRunId,
  ThreadId,
  type ScheduledTask,
  type ScheduledTaskListRunsInput,
  type ScheduledTaskListRunsResult,
  type ScheduledTaskListResult,
  type ScheduledTaskRun,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type RunsResult = AsyncResult.AsyncResult<ScheduledTaskListRunsResult, Error>;

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    canRead: true,
    focused: true,
    blurListeners: new Set<() => void>(),
    runInputs: [] as ScheduledTaskListRunsInput[],
    inventoryReads: 0,
    runAtoms: new Map<string, unknown>(),
    runs: null as unknown as (input: ScheduledTaskListRunsInput) => RunsResult,
    tasksAtom: null as unknown,
    sheet: { open: true, onClose: () => {} },
  },
}));

vi.mock("react-native", () => ({
  View: Children,
  Pressable: ({
    children,
    accessibilityLabel,
    disabled,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@react-navigation/native", () => {
  const navigation = {
    isFocused: () => mocks.focused,
    addListener: (_event: "blur", listener: () => void) => {
      mocks.blurListeners.add(listener);
      return () => mocks.blurListeners.delete(listener);
    },
  };
  return { useNavigation: () => navigation };
});
vi.mock("../../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/FitSheet", () => ({ FitSheet: Children }));
vi.mock("../../../components/ui/Sheet", () => ({
  Sheet: ({
    children,
    open,
    onClose,
  }: {
    children?: ReactNode;
    open?: boolean;
    onClose: () => void;
  }) => {
    mocks.sheet = { open: open ?? true, onClose };
    return children;
  },
}));
vi.mock("../../../components/ui/Menu", () => ({
  Menu: ({
    actions,
    onPressAction,
  }: {
    actions: readonly { id: string; title: string; state?: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) =>
    actions.map(({ id, title, state }) => (
      <button
        key={id}
        aria-pressed={state === "on"}
        onClick={() => onPressAction({ nativeEvent: { event: id } })}
      >
        Choose {title}
      </button>
    )),
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../../state/session", () => ({
  useEnvironmentScope: () => mocks.canRead,
  readEnvironmentScope: () => mocks.canRead,
}));
vi.mock("../../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    serverEnvironment: {
      scheduledTasksLive: () => {
        mocks.inventoryReads++;
        return mocks.tasksAtom;
      },
      scheduledTaskRuns: (target: { input: ScheduledTaskListRunsInput }) => {
        mocks.runInputs.push(target.input);
        const key = JSON.stringify(target.input);
        let atom = mocks.runAtoms.get(key);
        if (!atom) {
          atom = Atom.make(() => mocks.runs(target.input)).pipe(Atom.keepAlive);
          mocks.runAtoms.set(key, atom);
        }
        return atom;
      },
    },
  };
});

import { appAtomRegistry } from "../../../state/atom-registry";
import { ScheduledTaskHistorySheet } from "./ScheduledTaskHistorySheet";

const environmentId = EnvironmentId.make("environment");
const alphaId = ScheduledTaskId.make("alpha");
const betaId = ScheduledTaskId.make("beta");
const tasksAtom = Atom.make<AsyncResult.AsyncResult<ScheduledTaskListResult, never>>(
  AsyncResult.initial(),
).pipe(Atom.keepAlive);

function task(id: ScheduledTaskId, title: string): ScheduledTask {
  return {
    id,
    title,
    prompt: "Prompt",
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: "05:00" },
    projectId: ProjectId.make("project"),
    threadId: null,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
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
}

function run(id: string, taskId: ScheduledTaskId, thread: string | null = null): ScheduledTaskRun {
  return {
    id: ScheduledTaskRunId.make(id),
    taskId,
    startedAt: "2026-11-02T10:00:00.000Z",
    endedAt: "2026-11-02T10:01:00.000Z",
    status: "quiet",
    trigger: { type: "schedule", summary: `Summary ${id}` },
    threadId: thread === null ? null : ThreadId.make(thread),
    messageId: null,
    notifications: [],
    error: null,
  };
}

function deliverTasks(tasks: ScheduledTask[]) {
  appAtomRegistry.set(tasksAtom, AsyncResult.success({ tasks }));
}

let root: Root;
let container: HTMLDivElement;
const onClose = vi.fn();

function render(
  props: {
    canListAll?: boolean;
    initialTaskId?: ScheduledTaskId | null;
    projectFiltered?: boolean;
  } = {},
) {
  act(() =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ScheduledTaskHistorySheet
          environmentId={environmentId}
          environmentLabel="Environment"
          canListAll={props.canListAll ?? true}
          initialTaskId={props.initialTaskId ?? null}
          projectFiltered={props.projectFiltered ?? false}
          onClose={onClose}
        />
      </RegistryContext.Provider>,
    ),
  );
}

function button(label: string) {
  const element = Array.from(container.querySelectorAll("button")).find(
    (candidate) =>
      candidate.textContent === label || candidate.getAttribute("aria-label")?.startsWith(label),
  );
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
}

function lastInput() {
  return mocks.runInputs.at(-1);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  onClose.mockReset();
  mocks.canRead = true;
  mocks.focused = true;
  mocks.blurListeners.clear();
  mocks.runInputs = [];
  mocks.inventoryReads = 0;
  mocks.runAtoms.clear();
  mocks.tasksAtom = tasksAtom;
  deliverTasks([task(alphaId, "Alpha"), task(betaId, "Beta")]);
  mocks.runs = (input) =>
    AsyncResult.success(
      input.before === undefined
        ? {
            runs: [run(`${input.id ?? "all"}-1`, input.id ?? alphaId, "thread-1")],
            hasMore: true,
          }
        : { runs: [run(`${input.id ?? "all"}-2`, input.id ?? betaId)], hasMore: false },
    );
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

it("lists every automation's runs with one environment-wide read and live names", () => {
  render({ projectFiltered: true });
  expect(new Set(mocks.runInputs.map((input) => JSON.stringify(input)))).toEqual(
    new Set([JSON.stringify({})]),
  );
  expect(button("Choose All automations").getAttribute("aria-pressed")).toBe("true");
  expect(container.textContent).toContain("Shows runs from every project on this environment.");
  expect(container.textContent).toContain("Alpha");

  act(() => deliverTasks([task(alphaId, "Alpha renamed"), task(betaId, "Beta")]));
  expect(button("Alpha renamed").textContent).toContain("Alpha renamed");

  act(() => deliverTasks([task(betaId, "Beta")]));
  expect(container.textContent).toContain("Deleted automation");
});

it("offers no agent's wake as an automation to filter by", () => {
  deliverTasks([task(alphaId, "Alpha"), { ...task(betaId, "Wake later"), wake: true }]);
  render();
  expect(button("Choose Alpha")).toBeDefined();
  expect(() => button("Choose Wake later")).toThrow("Missing button");
});

it("says there are no automations when the only task is an agent's wake", () => {
  deliverTasks([{ ...task(betaId, "Wake later"), wake: true }]);
  render({ canListAll: false });
  expect(container.textContent).toContain("No automations on this environment.");
});

it("pages older and newer, and starts over when the automation changes", () => {
  render();
  act(() => button("Older").click());
  expect(lastInput()).toEqual({ before: "all-1" });
  expect(container.textContent).toContain("Page 2");
  act(() => button("Newer").click());
  expect(lastInput()).toEqual({});

  act(() => button("Older").click());
  act(() => button("Choose Beta").click());
  expect(lastInput()).toEqual({ id: betaId });
  expect(container.textContent).toContain("Page 1");
  act(() => button("Older").click());
  expect(lastInput()).toEqual({ id: betaId, before: "beta-1" });

  act(() => button("Choose All automations").click());
  expect(lastInput()).toEqual({});
});

it("returns to all runs on the newest page when the chosen automation is deleted", () => {
  render({ initialTaskId: alphaId });
  act(() => button("Older").click());
  expect(lastInput()).toEqual({ id: alphaId, before: "alpha-1" });
  act(() => deliverTasks([task(betaId, "Beta")]));
  expect(lastInput()).toEqual({});
});

it("keeps the environment-wide choice separate from an automation named all", () => {
  const allId = ScheduledTaskId.make("all");
  deliverTasks([task(allId, "All checks"), task(betaId, "Beta")]);
  render({ initialTaskId: allId });
  expect(lastInput()).toEqual({ id: allId });
  expect(button("Choose All checks").getAttribute("aria-pressed")).toBe("true");
  expect(button("Choose All automations").getAttribute("aria-pressed")).toBe("false");

  act(() => button("Choose All automations").click());
  expect(lastInput()).toEqual({});
  act(() => button("Choose All checks").click());
  expect(lastInput()).toEqual({ id: allId });
  act(() => button("Older").click());
  expect(lastInput()).toEqual({ id: allId, before: "all-1" });
  act(() => deliverTasks([task(betaId, "Beta")]));
  expect(lastInput()).toEqual({});
});

it("refreshes the newest page after a run finishes while an older page is open", () => {
  const starting = task(alphaId, "Alpha");
  deliverTasks([{ ...starting, lastRunAt: "2026-11-02T10:00:00.000Z" }]);
  let status = "running";
  mocks.runs = (input) =>
    AsyncResult.success(
      input.before === undefined
        ? { runs: [{ ...run("latest", alphaId, "thread-1"), status }], hasMore: true }
        : { runs: [run("older", betaId)], hasMore: false },
    );
  render();
  expect(button("Alpha, Running")).toBeDefined();
  act(() => button("Older").click());
  status = "quiet";
  act(() =>
    deliverTasks([
      {
        ...starting,
        lastRunAt: "2026-11-02T10:00:00.000Z",
        lastRunEndedAt: "2026-11-02T10:01:00.000Z",
      },
    ]),
  );
  expect(lastInput()).toEqual({ before: "latest" });
  expect(container.textContent).toContain("Page 2");
  act(() => button("Newer").click());
  expect(button("Alpha, Quiet")).toBeDefined();
});

it("does not call an automation deleted before its inventory loads", () => {
  appAtomRegistry.set(tasksAtom, AsyncResult.initial());
  render();
  expect(button("Automation, Quiet")).toBeDefined();
  expect(container.textContent).not.toContain("Deleted automation");
});

it("reads one automation at a time on hosts that cannot list all runs", () => {
  render({ canListAll: false, initialTaskId: alphaId });
  expect(new Set(mocks.runInputs.map((input) => JSON.stringify(input)))).toEqual(
    new Set([JSON.stringify({ id: alphaId })]),
  );
  expect(container.textContent).not.toContain("All automations");
  act(() => button("Older").click());
  expect(lastInput()).toEqual({ id: alphaId, before: "alpha-1" });

  const reads = mocks.runInputs.length;
  act(() => deliverTasks([task(betaId, "Beta")]));
  expect(mocks.runInputs).toHaveLength(reads);
  expect(container.textContent).toContain("Choose an automation to see its runs.");
});

it("stops reading all runs when the capability goes away and forgets the old page", () => {
  render();
  act(() => button("Older").click());
  const reads = mocks.runInputs.length;
  render({ canListAll: false });
  expect(mocks.runInputs).toHaveLength(reads);
  expect(container.textContent).toContain("Choose an automation to see its runs.");
  render({ canListAll: true });
  expect(lastInput()).toEqual({});
});

it("reads nothing without read access", () => {
  mocks.canRead = false;
  render();
  expect(mocks.runInputs).toEqual([]);
  expect(mocks.inventoryReads).toBe(0);
  expect(container.textContent).toContain("needs read access");
});

it("shows a failed read with a retry, and an empty history", () => {
  mocks.runs = () => AsyncResult.failure(Cause.fail(new Error("offline")));
  render();
  expect(container.textContent).toContain("Could not load runs");
  expect(button("Try again")).toBeDefined();

  act(() => root.unmount());
  root = createRoot(container);
  mocks.runAtoms.clear();
  mocks.runs = () => AsyncResult.success({ runs: [], hasMore: false });
  render();
  expect(container.textContent).toContain("No runs yet.");
});

it("opens a run's thread once, after the sheet finishes dismissing", () => {
  render();
  vi.useFakeTimers();
  act(() => button("Alpha, Quiet").click());
  expect(mocks.sheet.open).toBe(false);
  expect(onClose).not.toHaveBeenCalled();
  act(() => mocks.sheet.onClose());
  act(() => vi.runAllTimers());
  expect(onClose).toHaveBeenCalledExactlyOnceWith("thread-1");
});

it("opens no thread when the route blurs or read access ends before dismissal", () => {
  render();
  vi.useFakeTimers();
  act(() => button("Alpha, Quiet").click());
  act(() => mocks.blurListeners.forEach((listener) => listener()));
  act(() => vi.runAllTimers());
  expect(onClose).toHaveBeenCalledExactlyOnceWith(null);

  act(() => root.unmount());
  root = createRoot(container);
  onClose.mockReset();
  render();
  act(() => button("Alpha, Quiet").click());
  mocks.canRead = false;
  act(() => mocks.sheet.onClose());
  expect(onClose).toHaveBeenCalledExactlyOnceWith(null);
});
