import {
  presentPendingBackgroundWork,
  type PendingDelegatedTaskGroup,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  EnvironmentId,
  RunId,
  ThreadId,
  type OrchestrationV2PendingBackgroundTask,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { backgroundWorkFloatingStatus, backgroundWorkStopTargets } from "./floating-working-status";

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
const remoteGroup: PendingDelegatedTaskGroup = {
  ...group,
  items: group.items.map((item) => ({
    ...item,
    environmentId: EnvironmentId.make("remote-environment"),
  })),
};
const remoteTaskIds = new Set([overlappingTask.taskId]);
const stop = { label: "Stop", accessibilityLabel: "Stop", disabled: false, onPress: () => {} };

function status(
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  groups: ReadonlyArray<PendingDelegatedTaskGroup>,
  supportsThreadStop = true,
  knownRemoteTaskIds?: ReadonlySet<string>,
) {
  return backgroundWorkFloatingStatus({
    presentation: presentPendingBackgroundWork(tasks, undefined, groups),
    onPress: () => {},
    stop:
      backgroundWorkStopTargets(tasks, groups, supportsThreadStop, knownRemoteTaskIds).length > 0
        ? stop
        : null,
  });
}

it("shows remote group progress without Stop when a grouped task also appears in the shell", () => {
  expect(status([overlappingTask], [remoteGroup])).toMatchObject({
    kind: "background",
    label: "1 of 3 done · waiting on Review, Docs",
    accessibilityLabel: "1 of 3 done · waiting on Review, Docs",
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

it("keeps Stop when provider background tasks run beside a task group", () => {
  expect(status([overlappingTask, command], [remoteGroup], true, remoteTaskIds)).toMatchObject({
    label: "1 of 3 done · waiting on Review, Docs · Running · Run tests",
    action: stop,
  });
  expect(status([overlappingTask], [], true, remoteTaskIds)).toMatchObject({
    kind: "background",
    action: null,
  });
});

it("hides the status once no group or background task is pending", () => {
  expect(status([], [])).toBeNull();
});
