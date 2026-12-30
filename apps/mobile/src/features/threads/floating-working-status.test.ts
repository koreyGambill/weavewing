import {
  presentPendingBackgroundWork,
  type PendingDelegatedTaskGroup,
} from "@weave/client-runtime/state/thread-execution";
import {
  EnvironmentId,
  RunId,
  ThreadId,
  type OrchestrationV2PendingBackgroundTask,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  backgroundWorkFloatingStatus,
  backgroundWorkStopTargets,
  connectionFloatingStatus,
  openQueueLabel,
} from "./floating-working-status";

const group: PendingDelegatedTaskGroup = {
  runId: RunId.make("run-1"),
  done: 1,
  total: 3,
  items: [
    { taskId: "task-b", kind: "subagent", label: "Review", childThreadId: ThreadId.make("b") },
    { taskId: "task-c", kind: "subagent", label: "Docs", childThreadId: ThreadId.make("c") },
  ],
};
const command: OrchestrationV2PendingBackgroundTask = {
  taskId: "command-1",
  kind: "command",
  description: "Run tests",
  awaited: false,
};
const overlappingTask: OrchestrationV2PendingBackgroundTask = {
  taskId: "task-b",
  kind: "subagent",
  childThreadId: ThreadId.make("b"),
};
const remoteShellTask: OrchestrationV2PendingBackgroundTask = {
  taskId: "turn-item:delegated-task:review",
  kind: "subagent",
};
const remoteGroup: PendingDelegatedTaskGroup = {
  ...group,
  items: [
    {
      taskId: remoteShellTask.taskId,
      kind: "subagent",
      label: "Review",
      childThreadId: ThreadId.make("review"),
      environmentId: EnvironmentId.make("remote-environment"),
    },
  ],
  done: 2,
};
const stop = { label: "Stop", accessibilityLabel: "Stop", disabled: false, onPress: () => {} };

function status(
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  groups: ReadonlyArray<PendingDelegatedTaskGroup>,
  supportsThreadStop = true,
) {
  return backgroundWorkFloatingStatus({
    presentation: presentPendingBackgroundWork(tasks, groups),
    onPress: () => {},
    stop: backgroundWorkStopTargets(tasks, groups, supportsThreadStop).length > 0 ? stop : null,
  });
}

it("shows remote group progress without Stop when a grouped task also appears in the shell", () => {
  expect(status([remoteShellTask], [remoteGroup])).toMatchObject({
    kind: "background",
    label: "2 of 3 done · waiting on Review",
    accessibilityLabel: "2 of 3 done · waiting on Review",
    waiting: true,
    action: null,
  });
});

it("offers thread Stop for linked local children even without shell tasks", () => {
  expect(status([], [group])).toMatchObject({ action: stop });
  expect(status([overlappingTask], [group], false)).toMatchObject({ action: null });
  expect(
    backgroundWorkStopTargets([overlappingTask], [group], true).map((task) => task.taskId),
  ).toEqual(["task-b", "task-c"]);
});

it("keeps a remote-only shell row from offering Stop after reopening beyond its group history", () => {
  expect(status([remoteShellTask, command], [remoteGroup])).toMatchObject({
    label: "2 of 3 done · waiting on Review · Running · Run tests",
    action: stop,
  });
  expect(status([remoteShellTask], [])).toMatchObject({
    kind: "background",
    action: null,
  });
});

it("keeps Stop for a provider subagent without a local child or loaded history", () => {
  expect(status([{ taskId: "native-agent", kind: "subagent" }], [])).toMatchObject({
    action: stop,
  });
});

it("keeps Stop for a linked local delegated task without loaded history", () => {
  const localShellTask = {
    ...remoteShellTask,
    childThreadId: ThreadId.make("local-review"),
  };
  expect(status([localShellTask], [])).toMatchObject({ action: stop });
});

it("hides the status once no group or background task is pending", () => {
  expect(status([], [])).toBeNull();
});

describe("connectionFloatingStatus", () => {
  it.each([
    ["session-expired", "Session expired. Pair again", "pair"],
    ["access-removed", "Access removed. Pair again", "pair"],
    ["error", "Failed to connect to Laptop", "reconnect"],
  ] as const)("offers what helps after %s", (connectionState, label, action) => {
    const pressed: string[] = [];
    const status = connectionFloatingStatus({
      connectionError: null,
      connectionState,
      environmentLabel: "Laptop",
      onReconnect: () => pressed.push("reconnect"),
      onPairAgain: () => pressed.push("pair"),
    });
    expect(status).toMatchObject({ kind: "connection", label });
    if (status?.kind === "connection") status.onPress?.();
    expect(pressed).toEqual([action]);
  });
});

it("names one queued message in the singular", () => {
  expect(openQueueLabel(1)).toBe("Open queue, 1 message");
  expect(openQueueLabel(2)).toBe("Open queue, 2 messages");
});
