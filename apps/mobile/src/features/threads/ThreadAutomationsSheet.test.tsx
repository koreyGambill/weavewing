import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ThreadId, type ScheduledTask } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  query: {
    data: null as { tasks: ScheduledTask[] } | null,
    error: null as string | null,
    refresh: () => {},
  },
  canOperate: true,
  hasOperateScope: true,
  shells: [] as unknown[],
  setThreadEnabled: vi.fn(),
  otherCommand: vi.fn(),
  alert: vi.fn(),
  setThreadEnabledCommand: { permissionAtom: () => ({}) },
}));

vi.mock("react-native", () => ({
  View: (props: { children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => harness.canOperate }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { children?: ReactNode }) => <p>{props.children}</p>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; onPress: () => void }) => (
    <button type="button" onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: harness.alert }));
vi.mock("../../components/ui/FitSheet", () => ({
  FitSheet: (props: { children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: (props: { children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: (props: { accessory?: ReactNode }) => <div>{props.accessory}</div>,
}));
vi.mock("../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: (props: {
    accessibilityLabel: string;
    accessibilityHint?: string;
    value: boolean;
    disabled?: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <label>
      <input
        type="checkbox"
        aria-label={props.accessibilityLabel}
        aria-description={props.accessibilityHint}
        checked={props.value}
        disabled={props.disabled}
        onChange={() => props.onValueChange(!props.value)}
      />
    </label>
  ),
}));
vi.mock("../../state/entities", () => ({ useThreadShells: () => harness.shells }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => harness.query }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    scheduledTasksLive: () => ({}),
    setScheduledTaskThreadEnabled: harness.setThreadEnabledCommand,
  },
}));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: () => harness.hasOperateScope,
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === harness.setThreadEnabledCommand ? harness.setThreadEnabled : harness.otherCommand,
}));

import { supportsThreadAutomations, ThreadAutomationsSheet } from "./ThreadAutomationsSheet";

const environmentId = EnvironmentId.make("env-1");
const threadId = ThreadId.make("thread-child");
const thread = {
  id: threadId,
  environmentId,
  projectId: "project-a",
  lineage: { parentThreadId: "thread-parent" },
} as unknown as EnvironmentThreadShell;
const parent = {
  id: "thread-parent",
  environmentId,
  projectId: "project-a",
  lineage: { parentThreadId: null },
};

it.each([
  ["side chat", { relationshipToParent: "fork", sideChat: true }, false],
  ["provider subagent", { relationshipToParent: "subagent" }, false],
  ["listed fork", { relationshipToParent: "fork" }, true],
] as const)(
  "offers event automation controls for eligible lineages: %s",
  (_kind, partial, expected) => {
    const parentThreadId = ThreadId.make("thread-parent");
    const lineage = { parentThreadId, rootThreadId: parentThreadId, ...partial };
    expect(supportsThreadAutomations(true, lineage)).toBe(expected);
  },
);

const task = (id: string, fields: Record<string, unknown> = {}) =>
  ({
    id,
    title: id,
    threadId: null,
    enabled: true,
    schedule: { type: "event", event: "run_ended" },
    ...fields,
  }) as unknown as ScheduledTask;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = () =>
  act(async () => root.render(<ThreadAutomationsSheet thread={thread} onClose={() => {}} />));
const toggle = (label: string) =>
  container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);

beforeEach(() => {
  harness.query = { data: null, error: null, refresh: () => {} };
  harness.canOperate = true;
  harness.hasOperateScope = true;
  harness.shells = [thread, parent];
  harness.setThreadEnabled.mockReset();
  harness.otherCommand.mockReset();
  harness.alert.mockReset();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
});

it("lists only event automations that reach this thread through its lineage", async () => {
  harness.query.data = {
    tasks: [
      task("every thread"),
      task("descendants of parent", {
        schedule: {
          type: "event",
          event: "run_ended",
          threadIds: ["thread-parent"],
          includeDescendants: true,
        },
      }),
      task("parent only", {
        schedule: { type: "event", event: "run_ended", threadIds: ["thread-parent"] },
      }),
      task("other project", {
        schedule: { type: "event", event: "run_ended", projectId: "project-b" },
      }),
      task("status change", { schedule: { type: "event", event: "status_transition" } }),
      task("bound timer", { threadId, schedule: { type: "interval", everyMs: 60_000 } }),
    ],
  };
  await render();
  const labels = [...container.querySelectorAll("input")].map((input) =>
    input.getAttribute("aria-label"),
  );
  expect(labels).toEqual(["every thread", "descendants of parent"]);
});

it("turns an automation off and back on for this thread only, following live state", async () => {
  harness.query.data = { tasks: [task("watcher")] };
  harness.setThreadEnabled.mockResolvedValue({ _tag: "Success" });
  await render();
  expect(toggle("watcher")?.checked).toBe(true);

  await act(async () => toggle("watcher")?.click());
  expect(harness.setThreadEnabled).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { id: "watcher", threadId, enabled: false },
  });
  // The switch moves only when the live subscription reports the change.
  expect(toggle("watcher")?.checked).toBe(true);

  harness.query.data = { tasks: [task("watcher", { disabledThreadIds: [threadId] })] };
  await render();
  expect(toggle("watcher")?.checked).toBe(false);
  expect(toggle("watcher")?.getAttribute("aria-description")).toContain("Off for this thread");

  await act(async () => toggle("watcher")?.click());
  expect(harness.setThreadEnabled).toHaveBeenLastCalledWith({
    environmentId,
    input: { id: "watcher", threadId, enabled: true },
  });
  expect(harness.otherCommand).not.toHaveBeenCalled();
});

it("reports a failed change and leaves the switch on the server's state", async () => {
  harness.query.data = { tasks: [task("watcher")] };
  harness.setThreadEnabled.mockResolvedValue({
    _tag: "Failure",
    cause: Cause.fail(new Error("Automation not found.")),
  });
  await render();
  await act(async () => toggle("watcher")?.click());
  expect(harness.alert).toHaveBeenCalledWith(
    "Could not update automation",
    "Automation not found.",
  );
  expect(toggle("watcher")?.checked).toBe(true);
  expect(toggle("watcher")?.disabled).toBe(false);
});

it("disables the switch for an automation paused everywhere", async () => {
  harness.query.data = {
    tasks: [task("paused", { enabled: false, disabledThreadIds: [] })],
  };
  await render();
  expect(toggle("paused")?.checked).toBe(false);
  expect(toggle("paused")?.disabled).toBe(true);
  expect(toggle("paused")?.getAttribute("aria-description")).toContain("Paused everywhere");
});

it("shows state without changing it when the session can only read", async () => {
  harness.query.data = { tasks: [task("watcher", { disabledThreadIds: [threadId] })] };
  harness.canOperate = false;
  harness.hasOperateScope = false;
  await render();
  expect(toggle("watcher")?.checked).toBe(false);
  expect(toggle("watcher")?.disabled).toBe(true);
  await act(async () => toggle("watcher")?.click());
  expect(harness.setThreadEnabled).not.toHaveBeenCalled();
});

it.each([
  ["loading", { data: null, error: null }, "Loading automations…"],
  ["empty", { data: { tasks: [] }, error: null }, "No event automations run in this thread."],
  ["failed", { data: null, error: "Connection lost." }, "Connection lost."],
])("shows the %s state", async (_name, query, text) => {
  harness.query = { ...query, refresh: () => {} };
  await render();
  expect(container.textContent).toContain(text);
});
