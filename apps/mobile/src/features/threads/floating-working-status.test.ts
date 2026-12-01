import {
  presentPendingBackgroundWork,
  type PendingDelegatedTaskGroup,
} from "@t3tools/client-runtime/state/thread-execution";
import { RunId, ThreadId, type OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { backgroundWorkFloatingStatus } from "./floating-working-status";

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
const stop = { label: "Stop", accessibilityLabel: "Stop", disabled: false, onPress: () => {} };

function status(
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  groups: ReadonlyArray<PendingDelegatedTaskGroup>,
) {
  return backgroundWorkFloatingStatus({
    presentation: presentPendingBackgroundWork(tasks, undefined, groups),
    stoppableTaskCount: tasks.length,
    onPress: () => {},
    stop,
  });
}

it("shows an ended turn waiting on a task group without offering Stop", () => {
  expect(status([], [group])).toMatchObject({
    kind: "background",
    label: "1 of 3 done · waiting on Review, Docs",
    accessibilityLabel: "1 of 3 done · waiting on Review, Docs: Review, Docs",
    waiting: true,
    action: null,
  });
});

it("keeps Stop when provider background tasks run beside a task group", () => {
  expect(status([command], [group])).toMatchObject({
    label: "1 of 3 done · waiting on Review, Docs · Running · Run tests",
    action: stop,
  });
});

it("hides the status once no group or background task is pending", () => {
  expect(status([], [])).toBeNull();
});
