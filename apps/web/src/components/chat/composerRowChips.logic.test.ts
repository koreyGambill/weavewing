import { ProjectId, ScheduledTaskId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  automationRelationLabel,
  resolveComposerRowBranchPullRequest,
  resolveBrowsableThreadAutomations,
  resolveComposerRowPullRequestText,
  resolveThreadAutomations,
  summarizeComposerRowAutomations,
} from "./composerRowChips.logic";

describe("resolveComposerRowPullRequestText", () => {
  it("shows nothing for a thread with no pull request", () => {
    expect(resolveComposerRowPullRequestText({ badge: null, number: undefined })).toBeNull();
  });

  it("shows the number alone for one pull request, whatever its state", () => {
    for (const state of ["open", "merged", "closed", "draft"] as const) {
      expect(
        resolveComposerRowPullRequestText({
          badge: { kind: "pull-request", others: 0, state },
          number: 42,
        }),
      ).toEqual({ primary: "#42", more: 0, value: "#42" });
    }
    // A pull request found for the branch, with no linked list, has no badge.
    expect(resolveComposerRowPullRequestText({ badge: null, number: 7 })?.value).toBe("#7");
  });

  it("adds how many more the thread links", () => {
    expect(
      resolveComposerRowPullRequestText({
        badge: { kind: "pull-request", others: 2, state: "open" },
        number: 42,
      }),
    ).toEqual({ primary: "#42", more: 2, value: "#42 +2" });
    expect(
      resolveComposerRowPullRequestText({
        badge: { kind: "stack", layers: 3, state: "open" },
        number: 42,
      })?.value,
    ).toBe("#42 +2");
  });

  it("counts a stack's layers when it has no current pull request", () => {
    expect(
      resolveComposerRowPullRequestText({
        badge: { kind: "stack", layers: 3, state: "merged" },
        number: undefined,
      })?.value,
    ).toBe("3");
  });
});

describe("resolveComposerRowBranchPullRequest", () => {
  const pr = {
    number: 7,
    title: "Retry count",
    url: "https://github.com/acme/render/pull/7",
    baseRef: "main",
    headRef: "feature/a",
    state: "open" as const,
  };
  const status = { refName: "feature/a", pr };

  it("uses the branch's open pull request while the picker shows the thread's branch", () => {
    expect(
      resolveComposerRowBranchPullRequest({
        threadBranch: "feature/a",
        pickerBranch: "feature/a",
        gitStatus: status,
      }),
    ).toEqual(pr);
    // No picker in the row, such as an embedded view.
    expect(
      resolveComposerRowBranchPullRequest({
        threadBranch: "feature/a",
        pickerBranch: undefined,
        gitStatus: status,
      }),
    ).toEqual(pr);
  });

  it("shows none while the picker shows a ref the thread has not recorded", () => {
    // A checkout to feature/b is in flight: the picker already shows it, the status does not.
    expect(
      resolveComposerRowBranchPullRequest({
        threadBranch: "feature/a",
        pickerBranch: "feature/b",
        gitStatus: status,
      }),
    ).toBeNull();
  });
});

describe("resolveThreadAutomations", () => {
  const NOW = Date.parse("2026-12-09T12:00:00.000Z");
  const threadId = ThreadId.make("thread-a");
  const thread = { threadId, projectId: "project-a", lineage: [threadId] };
  const nightly = {
    id: ScheduledTaskId.make("nightly"),
    title: "Nightly",
    threadId: null,
    enabled: true,
    nextRunAt: new Date(NOW + 13 * 3_600_000).toISOString(),
  };
  const sweep = { id: ScheduledTaskId.make("sweep"), title: "Sweep", threadId, enabled: false };
  const elsewhere = {
    id: ScheduledTaskId.make("elsewhere"),
    title: "Elsewhere",
    threadId: ThreadId.make("thread-b"),
    enabled: true,
  };
  const watcher = {
    id: ScheduledTaskId.make("watcher"),
    title: "Land watcher",
    threadId: null,
    enabled: true,
    schedule: { type: "event" as const, event: "thread_settled" as const },
  };
  const resolve = (
    tasks: ReadonlyArray<typeof nightly | typeof sweep | typeof elsewhere | typeof watcher> | null,
    startedByTaskId: ScheduledTaskId | null | undefined = null,
  ) => resolveThreadAutomations({ threadId, startedByTaskId, tasks, thread });
  const relations = (automations: ReturnType<typeof resolve>) =>
    automations.map(({ id, relation, enabled }) => ({ id, relation, enabled }));

  it("is empty with no automation, and until the list arrives", () => {
    expect(resolve([nightly])).toEqual([]);
    expect(resolve(null, nightly.id)).toEqual([]);
    expect(summarizeComposerRowAutomations([], NOW)).toBeNull();
  });

  it("names the automation that started the thread and when it fires next", () => {
    const automations = resolve([nightly, elsewhere], nightly.id);
    expect(relations(automations)).toEqual([
      { id: nightly.id, relation: "started", enabled: true },
    ]);
    expect(summarizeComposerRowAutomations(automations, NOW)?.next).toBe("Nightly in 13h");
  });

  it("leaves out a starter that was deleted, keeping the tasks that still send here", () => {
    expect(relations(resolve([sweep], nightly.id))).toEqual([
      { id: sweep.id, relation: "targets", enabled: false },
    ]);
    expect(resolve([elsewhere], nightly.id)).toEqual([]);
  });

  it("finds tasks that send to the thread and says when one is paused", () => {
    const [target] = resolve([nightly, sweep]);
    expect(automationRelationLabel(target!)).toBe("Sends here · paused");
  });

  it("lists a task that both started and targets the thread once", () => {
    const started = { ...nightly, threadId };
    expect(relations(resolve([started], started.id))).toEqual([
      { id: started.id, relation: "started", enabled: true },
    ]);
  });

  it("counts event rules that reach the thread unless switched off there", () => {
    const automations = resolve([sweep, nightly, watcher], nightly.id);
    expect(automations.map((automation) => automation.relation)).toEqual([
      "started",
      "targets",
      "event",
    ]);
    expect(summarizeComposerRowAutomations(automations, NOW)).toMatchObject({
      count: 3,
      next: "Nightly in 13h",
      description: "Automations: Nightly, Sweep, Land watcher. Next: Nightly in 13h",
    });
    expect(resolve([{ ...watcher, disabledThreadIds: [threadId] } as typeof watcher])).toEqual([]);
    const otherProject = {
      ...watcher,
      schedule: { ...watcher.schedule, projectIds: [ProjectId.make("project-b")] },
    };
    expect(resolve([otherProject as typeof watcher])).toEqual([]);
  });

  it("names an event rule as next only when nothing has a time", () => {
    expect(summarizeComposerRowAutomations(resolve([watcher]), NOW)?.next).toBe(
      "Land watcher on event",
    );
    expect(summarizeComposerRowAutomations(resolve([sweep]), NOW)).toMatchObject({
      next: "Sweep",
      description: "Automation: Sweep, sends here · paused",
    });
    expect(
      summarizeComposerRowAutomations(resolve([sweep, { ...sweep, id: nightly.id }]), NOW)?.next,
    ).toBeNull();
  });
});

it("keeps wakes out of the thread's automations", () => {
  const threadId = ThreadId.make("thread-a");
  const thread = { threadId, projectId: "project-a", lineage: [threadId] };
  const runAt = "2026-12-09T14:00:00.000Z";
  const deploy = {
    id: ScheduledTaskId.make("deploy"),
    title: "Check the deploy",
    threadId,
    enabled: true,
    wake: true,
    schedule: { type: "once" as const, runAt },
    nextRunAt: runAt,
  };
  const rule = { ...deploy, id: ScheduledTaskId.make("rule"), title: "Reminder", wake: undefined };
  expect(
    resolveThreadAutomations({ threadId, startedByTaskId: null, tasks: [deploy, rule], thread }),
  ).toEqual([expect.objectContaining({ id: rule.id, relation: "targets" })]);
});

describe("resolveBrowsableThreadAutomations", () => {
  const threadId = ThreadId.make("thread-a");
  const thread = { threadId, projectId: "project-a", lineage: [threadId] };
  const rule = (id: string, fields: Record<string, unknown> = {}) => ({
    id: ScheduledTaskId.make(id),
    title: id,
    threadId: null,
    enabled: true,
    schedule: { type: "event" as const, event: "thread_settled" as const },
    ...fields,
  });
  const browse = (tasks: ReadonlyArray<ReturnType<typeof rule>> | null) =>
    resolveBrowsableThreadAutomations({ tasks, thread }).map(({ id, state }) => ({ id, state }));

  it("excludes the rule that started the thread even when its event filter matches", () => {
    const starter = rule("starter");
    expect(
      resolveBrowsableThreadAutomations({ tasks: [starter], thread, startedByTaskId: starter.id }),
    ).toEqual([]);
  });

  it("lists matching event rules with whether each runs here, including ones switched off here", () => {
    expect(
      browse([
        rule("on"),
        rule("off", { disabledThreadIds: [threadId] }),
        rule("paused", { enabled: false, disabledThreadIds: [threadId] }),
      ]),
    ).toEqual([
      { id: "on", state: "on" },
      { id: "off", state: "off-here" },
      { id: "paused", state: "paused" },
    ]);
  });

  it("leaves out rules that start or send to the thread, other projects' rules and wakes", () => {
    expect(
      browse([
        rule("targets", { threadId }),
        rule("timed", { schedule: { type: "interval", everyMs: 3_600_000 } }),
        rule("other-project", {
          schedule: {
            type: "event",
            event: "thread_settled",
            projectIds: [ProjectId.make("project-b")],
          },
        }),
        rule("wake", { wake: true }),
        rule("no-schedule", { schedule: undefined }),
      ]),
    ).toEqual([]);
  });

  it("is empty until the list and the thread arrive", () => {
    expect(browse(null)).toEqual([]);
    expect(resolveBrowsableThreadAutomations({ tasks: [rule("on")], thread: null })).toEqual([]);
  });
});
