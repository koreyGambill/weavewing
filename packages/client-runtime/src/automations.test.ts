import type { ScheduledTask } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { automationAppliesTo, automationThreadContext, runOutcomeLabel } from "./automations.ts";

const thread = {
  threadId: "thread:child",
  projectId: "project:a",
  lineage: ["thread:child", "thread:root"],
};
const event = (fields: Record<string, unknown>) =>
  ({
    threadId: null,
    schedule: { type: "event", event: "run_ended", ...fields },
  }) as unknown as Pick<ScheduledTask, "threadId" | "schedule">;

it.each([
  [
    "bound to the thread",
    { threadId: "thread:child", schedule: { type: "interval", everyMs: 60_000 } },
    "bound",
  ],
  [
    "an unbound schedule",
    { threadId: null, schedule: { type: "interval", everyMs: 60_000 } },
    null,
  ],
  ["every thread", event({}), "event"],
  ["its project", event({ projectId: "project:a" }), "event"],
  ["another project", event({ projectId: "project:b" }), null],
  ["a channel's posts", event({ event: "channel_post", channelId: "channel" }), null],
  ["listed threads", event({ threadIds: ["thread:child"] }), "event"],
  ["an ancestor without descendants", event({ threadIds: ["thread:root"] }), null],
  [
    "an ancestor with descendants",
    event({ threadIds: ["thread:root"], includeDescendants: true }),
    "event",
  ],
] as const)("an automation for %s applies as %s", (_name, task, expected) => {
  expect(automationAppliesTo(task as Pick<ScheduledTask, "threadId" | "schedule">, thread)).toBe(
    expected,
  );
});

it.each([
  [{ status: "skipped", skipCount: 3 }, "Skipped ×3"],
  [{ status: "budget_stopped" }, "Stopped at its budget"],
  [{ status: "new_outcome" }, "new outcome"],
])("labels recorded automation outcomes (%j)", (run, label) => {
  expect(runOutcomeLabel(run)).toBe(label);
});

const shell = (
  id: string,
  parentThreadId: string | null,
  extra: { environmentId?: string; delegatedFrom?: { threadId: string } } = {},
) => ({
  id,
  environmentId: extra.environmentId ?? "env:a",
  projectId: "project:a",
  lineage: { parentThreadId },
  delegatedFrom: extra.delegatedFrom,
});

it("walks a thread's parents and delegating threads in its own environment", () => {
  const shells = [
    shell("thread:child", "thread:parent"),
    shell("thread:parent", null, { delegatedFrom: { threadId: "thread:lead" } }),
    shell("thread:lead", "thread:elsewhere-root"),
    shell("thread:elsewhere-root", "thread:not-walked", { environmentId: "env:b" }),
  ];
  expect(automationThreadContext(shells[0]!, shells)).toEqual({
    threadId: "thread:child",
    projectId: "project:a",
    lineage: ["thread:child", "thread:parent", "thread:lead", "thread:elsewhere-root"],
  });
});

it("stops walking a thread's lineage at a cycle", () => {
  const shells = [shell("thread:a", "thread:b"), shell("thread:b", "thread:a")];
  expect(automationThreadContext(shells[0]!, shells).lineage).toEqual(["thread:a", "thread:b"]);
});
