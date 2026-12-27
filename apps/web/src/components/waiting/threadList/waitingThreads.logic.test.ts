import { threadRequest } from "@weave/client-runtime/waiting-attention";
import type {
  EnvironmentId,
  ProjectId,
  ThreadId,
  WaitingCounts,
  WaitingItemSummary,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  waitingBadge,
  waitingFilterThreads,
  waitingToolLists,
} from "../../questions/waitingTool.logic";
import { sidebarThreadNeed } from "../../sidebar/sidebarArcs.logic";
import {
  machineLabels,
  sameWaitingThreads,
  selectWaitingThreads,
  splitSnoozedWaitingThreads,
  waitingShortcutAction,
  type WaitingThreadSource,
} from "./waitingThreads.logic";

const ENV = "env-a" as EnvironmentId;
const OTHER_ENV = "env-b" as EnvironmentId;

const counts = (partial: Partial<WaitingCounts>): WaitingCounts => ({
  question: 0,
  task: 0,
  discussing: 0,
  liveQuestions: 0,
  live: 0,
  ...partial,
});

const row = (
  kind: WaitingItemSummary["kind"],
  ref: string,
  state: WaitingItemSummary["state"] = "open",
): WaitingItemSummary => ({ kind, ref, key: ref, title: ref, state });

const thread = (
  id: string,
  updatedAtMs: number,
  waitingCounts: WaitingCounts | undefined,
  extra: Partial<WaitingThreadSource> = {},
): WaitingThreadSource => ({
  environmentId: ENV,
  id: id as ThreadId,
  title: `Thread ${id}`,
  updatedAt: new Date(updatedAtMs).toISOString(),
  archivedAt: null,
  waitingCounts,
  ...extra,
});

const ids = (entries: ReadonlyArray<{ readonly ref: { readonly threadId: string } }>) =>
  entries.map((entry) => entry.ref.threadId);

describe("a thread stopped on a request", () => {
  const cards = { waiting: [row("question", "Q1")] };
  const samples: ReadonlyArray<{
    readonly source: WaitingThreadSource;
    readonly status: Parameters<typeof sidebarThreadNeed>[1];
    /** How many things it holds, for the lists that count things. */
    readonly things: number;
  }> = [
    { source: thread("quiet", 9, undefined), status: "ready", things: 0 },
    { source: thread("card", 8, counts({ question: 1 }), cards), status: "ready", things: 1 },
    {
      source: thread("approval", 1, undefined, { hasPendingApprovals: true }),
      status: "approval",
      things: 1,
    },
    {
      source: thread("both", 2, counts({ question: 1 }), { ...cards, hasPendingUserInput: true }),
      status: "input",
      things: 2,
    },
    {
      source: thread("helper", 3, undefined, { pendingSubagentRequest: "approval" }),
      status: "approval",
      things: 1,
    },
  ];
  const sources = samples.map(({ source }) => source);

  it("lists first and once, also where waiting cards are off", () => {
    expect(ids(selectWaitingThreads(sources, [ENV]).waiting)).toEqual([
      "helper",
      "both",
      "approval",
      "card",
    ]);
    expect(ids(selectWaitingThreads(sources, []).waiting)).toEqual(["helper", "both", "approval"]);
  });

  it("is one thread to the list, the sidebar and its F8 step, and the Collaboration badge", () => {
    const listed = new Set(ids(selectWaitingThreads(sources, [ENV]).waiting));
    const lists = waitingToolLists(
      sources.map((source) => ({
        ...source,
        projectId: "project" as ProjectId,
        running: false,
        request: threadRequest(source),
      })),
      [ENV],
    );
    const counted = waitingFilterThreads(lists).map(({ ref }) => ref.threadId);
    expect(new Set(counted)).toEqual(listed);
    expect(waitingBadge(lists).count).toBe(samples.reduce((sum, { things }) => sum + things, 0));
    for (const { source, status, things } of samples) {
      const need = sidebarThreadNeed(source, status, true);
      expect(need !== null).toBe(listed.has(source.id));
      expect(need === null ? 0 : 1 + need.more).toBe(things);
    }
  });
});

describe("selectWaitingThreads", () => {
  it("names a design group once and subtracts each of its choices from the row's '+N more'", () => {
    const choice = (ref: string) => ({ ...row("question", ref), group: "G1" });
    const [entry] = selectWaitingThreads(
      [
        thread("design", 1, counts({ question: 6, task: 1, live: 7 }), {
          waiting: [
            choice("Q1"),
            choice("Q2"),
            choice("Q3"),
            choice("Q4"),
            row("question", "Q5"),
            row("question", "Q6"),
            row("task", "T1"),
          ],
        }),
      ],
      [ENV],
    ).waiting;
    expect(entry!.items.map((item) => item.ref)).toEqual(["G1", "Q5", "Q6"]);
    // The row says "+{total - named} more": the one task it does not name.
    const total = entry!.counts.reduce((sum, { count }) => sum + count, 0);
    const named = entry!.items.reduce((sum, item) => sum + item.rows, 0);
    expect(total - named).toBe(1);
  });

  it("counts threads from exact counts, newest change first, whatever the listed rows say", () => {
    const result = selectWaitingThreads(
      [
        thread("old", 1, counts({ task: 40, live: 40 }), { waiting: [row("task", "T40")] }),
        thread("new", 3, counts({ question: 1, task: 2, live: 3 })),
        // Listed rows that the exact counts no longer count do not make a thread wait.
        thread("stale", 2, counts({}), { waiting: [row("task", "T1")] }),
      ],
      [ENV],
    );
    expect(ids(result.waiting)).toEqual(["new", "old"]);
    expect(result.waiting[1]!.counts).toEqual([{ kind: "task", count: 40 }]);
    expect(result.waiting[0]!.counts).toEqual([
      { kind: "question", count: 1 },
      { kind: "task", count: 2 },
    ]);
  });

  it("names the first open items the user has not answered, so a row says what it waits on", () => {
    const result = selectWaitingThreads(
      [
        thread("t", 1, counts({ question: 4, live: 4 }), {
          waiting: [
            row("question", "Q1", "settled"),
            { ...row("question", "Q2"), sent: true },
            row("question", "Q3"),
            row("task", "T4"),
            row("question", "Q5"),
            row("question", "Q6"),
          ],
        }),
      ],
      [ENV],
    );
    expect(result.waiting[0]!.items.map((item) => item.ref)).toEqual(["Q3", "T4", "Q5"]);
  });

  it("lists a thread only being discussed as waiting on the agent, not on the user", () => {
    const result = selectWaitingThreads(
      [thread("talk", 1, counts({ discussing: 1, live: 1 }))],
      [ENV],
    );
    expect(result.waiting).toEqual([]);
    expect(ids(result.onAgent)).toEqual(["talk"]);
  });

  it("reads counts an older build wrote as the strip does: rows stand in for discussions", () => {
    const older: WaitingCounts = { question: 0, task: 0 };
    const result = selectWaitingThreads(
      [
        thread("older", 1, older, { waiting: [row("question", "Q1", "discussing")] }),
        thread("none", 2, undefined, { waiting: [row("task", "T1")] }),
      ],
      [ENV],
    );
    expect(result.waiting).toEqual([]);
    expect(ids(result.onAgent)).toEqual(["older"]);
    expect(result.onAgent[0]!.discussing).toBe(1);
  });

  it("leaves out archived threads and environments with waiting cards off", () => {
    const result = selectWaitingThreads(
      [
        thread("archived", 1, counts({ task: 1 }), { archivedAt: "2026-01-01T00:00:00.000Z" }),
        thread("off", 1, counts({ task: 1 }), { environmentId: OTHER_ENV }),
        thread("on", 1, counts({ task: 1 })),
      ],
      [ENV],
    );
    expect(ids(result.waiting)).toEqual(["on"]);
  });

  it("never lists a thread for proposed decisions or instructions alone", () => {
    // A real shell carries these counts; the list must ignore them.
    const proposed = { pendingDecisionCount: 2, recordDraftCount: 1 };
    const result = selectWaitingThreads(
      [
        thread("decides", 2, undefined, { ...proposed, waiting: [] }),
        thread("proposes", 1, counts({ task: 3 }), { ...proposed, environmentId: OTHER_ENV }),
      ],
      [ENV],
    );
    expect(result).toEqual({ waiting: [], onAgent: [] });
  });
});

describe("splitSnoozedWaitingThreads", () => {
  const NOW = "2026-12-15T12:00:00.000Z";
  const listed = selectWaitingThreads(
    [
      thread("awake", 4, counts({ task: 1 })),
      thread("dozing", 3, counts({ question: 1, live: 1 }), {
        snoozedUntil: "2026-12-15T13:00:00.000Z",
      }),
      thread("woken", 2, counts({ task: 2 }), { snoozedUntil: "2026-12-15T11:00:00.000Z" }),
      thread("talking", 1, counts({ discussing: 1, live: 1 }), {
        snoozedUntil: "2026-12-16T00:00:00.000Z",
      }),
    ],
    [ENV],
  );

  it("sets apart threads snoozed at the clock, on either list, and keeps woken threads", () => {
    const { awake, snoozed } = splitSnoozedWaitingThreads(listed, NOW);
    expect(ids(awake.waiting)).toEqual(["awake", "woken"]);
    expect(awake.onAgent).toEqual([]);
    expect(ids(snoozed.waiting)).toEqual(["dozing"]);
    expect(ids(snoozed.onAgent)).toEqual(["talking"]);
  });

  it("leaves a snoozed thread asleep when a restart holds its message", () => {
    const held = selectWaitingThreads(
      [
        thread("held", 2, counts({}), { heldByRestart: "not-sent" }),
        thread("held asleep", 1, counts({}), {
          heldByRestart: "not-sent",
          snoozedUntil: "2026-12-15T13:00:00.000Z",
        }),
      ],
      [],
    );
    const { awake, snoozed } = splitSnoozedWaitingThreads(held, NOW);
    expect(awake.waiting.map(({ request }) => request?.text)).toEqual([
      "Not sent: Weavewing restarted",
    ]);
    expect(ids(snoozed.waiting)).toEqual(["held asleep"]);
  });

  it("returns the threads themselves while none is snoozed at the clock", () => {
    const { awake, snoozed } = splitSnoozedWaitingThreads(listed, "2026-12-16T01:00:00.000Z");
    expect(awake).toBe(listed);
    expect(snoozed).toEqual({ waiting: [], onAgent: [] });
  });

  it("treats a changed snooze as a change, so a new snooze re-renders the list", () => {
    const resnoozed = selectWaitingThreads(
      [thread("awake", 4, counts({ task: 1 }), { snoozedUntil: "2026-12-15T13:00:00.000Z" })],
      [ENV],
    );
    const before = selectWaitingThreads([thread("awake", 4, counts({ task: 1 }))], [ENV]);
    expect(sameWaitingThreads(before, resnoozed)).toBe(false);
  });
});

describe("machineLabels", () => {
  const machine = (environmentId: EnvironmentId, enabled: boolean, connected: boolean) => ({
    environmentId,
    label: `Machine ${environmentId}`,
    enabled,
    connected,
  });

  it("names machines only while more than one is enabled", () => {
    expect(machineLabels([machine(ENV, true, true), machine(OTHER_ENV, false, false)])).toBeNull();
    expect(
      machineLabels([machine(ENV, true, true), machine(OTHER_ENV, true, true)])?.get(OTHER_ENV),
    ).toBe("Machine env-b");
  });

  it("keeps naming an offline machine whose threads still list, and says it is offline", () => {
    const labels = machineLabels([machine(ENV, true, true), machine(OTHER_ENV, true, false)]);
    expect(labels?.get(ENV)).toBe("Machine env-a");
    expect(labels?.get(OTHER_ENV)).toBe("Machine env-b (offline)");
  });
});

describe("waitingShortcutAction", () => {
  it("says nothing waits only while the feature is on, and declines while it is off everywhere", () => {
    expect(waitingShortcutAction(1, true)).toBe("open");
    expect(waitingShortcutAction(1, false)).toBe("empty");
    expect(waitingShortcutAction(0, false)).toBe("off");
    // A decision still waits where waiting cards are off everywhere.
    expect(waitingShortcutAction(0, true)).toBe("open");
  });
});
