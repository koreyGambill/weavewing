import {
  EnvironmentId,
  GroupId,
  GoalCheckId,
  GoalDecisionId,
  GroupError,
  MessageId,
  ProjectId,
  ThreadId,
  type Group,
  type GroupProjection,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  cardsOn: [] as Array<string>,
  threads: [] as Array<unknown>,
  questions: undefined as Array<unknown> | undefined,
  opened: [] as Array<unknown>,
  canChange: true,
  sent: [] as Array<unknown>,
  refused: null as unknown,
  sources: undefined as Array<unknown> | undefined,
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: (props: { children?: ReactNode; disabled?: boolean; onPress?: () => void }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.children}
    </button>
  ),
  TextInput: (props: { value?: string; onChangeText?: (text: string) => void }) => (
    <input
      value={props.value}
      onInput={(event) => props.onChangeText?.(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../../lib/uuid", () => ({ uuidv4: () => "id" }));
vi.mock("../../../state/session", () => ({ useEnvironmentScope: () => harness.canChange }));
vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand: () => async (sent: { input: { commands: Array<unknown> } }) => {
    harness.sent.push(...sent.input.commands);
    return harness.refused === null
      ? AsyncResult.success(undefined)
      : AsyncResult.fail(harness.refused);
  },
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => harness.cardsOn }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: () => {} }));
vi.mock("../../../state/entities", () => ({
  useThreadShell: () => null,
  useThreadShells: () => harness.threads,
}));
vi.mock("../../../state/groups", () => ({
  useGroupProjection: () => null,
  useLiveShellEnvironments: () => new Set(["env-1"]),
  useGroupHistory: () => null,
  groupEnvironment: {},
  useGoalDecisionSources: () => harness.sources,
}));
vi.mock("./DecisionMessage", () => ({
  DecisionMessage: ({ message }: { message: { text: string } }) => <p>{message.text}</p>,
}));
vi.mock("../WorkStatusMark", () => ({
  WORK_STATUS_TEXT_CLASS: {},
  WorkStatusMark: ({ status }: { status: string }) => <i data-status={status} />,
}));
vi.mock("../../archive/useArchivedThreadSnapshots", () => ({
  useArchivedThreadSnapshots: () => ({ snapshots: [] }),
}));
vi.mock("../../../state/thread-questions", () => ({
  useThreadQuestionsWorkspace: (ref: unknown) => ({
    workspace: ref && harness.questions ? { questions: harness.questions } : null,
  }),
}));
vi.mock("../../../state/waiting-scopes", () => ({ waitingCardsEnvironmentIdsAtom: {} }));
vi.mock("../useDismissThenOpenThread", () => ({
  useDismissThenOpenThread: () => ({
    open: true,
    onSheetClose: () => {},
    openThread: (...target: Array<unknown>) => harness.opened.push(target),
  }),
}));

import { pendingThreadMessageJump } from "../threadMessageJump";
import { MobileGoalsSheet } from "./MobileGoalsContent";

const environmentId = EnvironmentId.make("env-1");
const at = "2026-12-09T00:00:00.000Z";
const initiativeId = GroupId.make("00000000-0000-4000-8000-000000000001");
const goalId = GroupId.make("00000000-0000-4000-8000-000000000002");

function group(id: GroupId, parentId: GroupId | null, name: string): Group {
  return {
    id,
    name,
    parentId,
    homeProject: { environmentId, projectId: ProjectId.make("project-1") },
    kind: parentId === null ? "initiative" : "goal",
    order: 0,
    notes: "",
    notesEditedAt: null,
    status: null,
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: at,
    updatedAt: at,
  };
}

const initiative = group(initiativeId, null, "Launch");
const goal = group(goalId, initiativeId, "Write notes");
const projection: GroupProjection = { sequence: 1, groups: [initiative, goal], memberships: [] };

harness.threads = [
  {
    environmentId,
    id: ThreadId.make("writer"),
    title: "Writer",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "writer" },
    delegatedFrom: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    archivedAt: null,
    updatedAt: at,
    runtime: {
      status: "idle",
      activeRunId: null,
      providerInstanceId: "test",
      providerName: null,
      lastError: null,
      updatedAt: at,
    },
    waiting: [],
    waitingCounts: { question: 0, task: 0 },
    waitingFlags: [
      { ref: "F1", reason: "Launch email", state: "open", since: at, targetGroupId: initiativeId },
      { ref: "F2", reason: "Notes draft", state: "open", since: at, targetGroupId: goalId },
    ],
  },
];

function render(
  over: Partial<Group> = {},
  memberships: GroupProjection["memberships"] = [],
  arc: Partial<Group> = {},
) {
  const shown = { ...goal, ...over };
  const lead = { ...initiative, ...arc };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <MobileGoalsSheet
        goals={{
          kind: "lead",
          initiatives: [lead],
          goals: [shown],
          environmentId,
          projection: { ...projection, groups: [lead, shown], memberships },
        }}
        onClose={() => {}}
      />,
    ),
  );
  const count = (text: string) => container.textContent!.split(text).length - 1;
  const expandGoal = () =>
    act(() =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent?.startsWith("Write notes"))!
        .click(),
    );
  const press = (text: string) =>
    act(() =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent?.startsWith(text))!
        .click(),
    );
  const marks = () =>
    [...container.querySelectorAll<HTMLElement>("[data-status]")].map(
      ({ dataset }) => dataset.status,
    );
  /** Presses what sends a change, and waits for the answer. */
  const send = (text: string) => act(async () => press(text));
  const type = (text: string) =>
    act(() => {
      const input = container.querySelector("input")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  return { count, expandGoal, marks, press, send, type, unmount: () => act(() => root.unmount()) };
}

describe("MobileGoalsSheet", () => {
  it.each([
    ["blocked", "blocked"],
    ["paused", "paused"],
    ["active", "open"],
    ["needs_you", "needs you"],
  ] as const)("marks a goal recorded %s with nobody on it as %s", (status, mark) => {
    const sheet = render({ status });
    try {
      expect(sheet.marks()).toEqual([mark]);
    } finally {
      sheet.unmount();
    }
  });

  it("shows a finished goal that no longer holds with its reason, and takes the user's word on it", async () => {
    const broken: Partial<Group> = {
      status: "done",
      keepChecking: {
        id: "watch",
        revision: 2,
        promise: "It stays fast.",
        look: "The trace",
        until: "2099-01-01",
        state: "wrong",
        since: "2026-12-09",
        answers: [
          {
            lookId: "second",
            look: "second",
            at,
            verdict: "wrong",
            sentence: "It takes nine seconds.",
            evidence: ["trace.log:4 shows 9012 ms"],
          },
        ],
        days: [],
        falseAlarms: [],
      },
    };
    harness.sent.length = 0;
    const sheet = render(broken);
    try {
      // It stands among the open goals, not behind the finished ones.
      expect(sheet.marks()).toEqual(["broken"]);
      expect(sheet.count("No longer holds")).toBe(1);
      expect(sheet.count("finished goal")).toBe(0);
      sheet.expandGoal();
      expect(sheet.count("It takes nine seconds.")).toBe(1);
      expect(sheet.count("trace.log:4 shows 9012 ms")).toBe(1);
      await sheet.send("Check now");
      sheet.press("False alarm");
      await sheet.send("It still holds");
      expect(harness.sent).toHaveLength(1);
      sheet.type("That was my own laptop.");
      harness.refused = new GroupError({ reason: "checking-not-wrong" });
      await sheet.send("It still holds");
      expect(sheet.count("Nothing is reported wrong on this goal now.")).toBe(1);
      const seen = { id: "watch", revision: 2 };
      expect(harness.sent).toEqual([
        { type: "group.check-now", groupId: goalId, seen },
        {
          type: "group.false-alarm",
          groupId: goalId,
          seen,
          finding: "second",
          reason: "That was my own laptop.",
        },
      ]);
    } finally {
      harness.refused = null;
      sheet.unmount();
    }

    harness.canChange = false;
    const readOnly = render(broken);
    try {
      readOnly.expandGoal();
      expect(readOnly.count("It takes nine seconds.")).toBe(1);
      expect(readOnly.count("Check now") + readOnly.count("False alarm")).toBe(0);
    } finally {
      harness.canChange = true;
      readOnly.unmount();
    }
  });

  it("keeps decisions under More with their reasons, the withdrawn ones labelled", () => {
    const record = {
      id: GoalDecisionId.make("10000000-0000-4000-8000-000000000001"),
      kind: "product",
      choice: "Allow administrators only",
      rationale: "Protect private notes",
      decidedBy: "user",
      recordedBy: { kind: "thread", environmentId, threadId: ThreadId.make("writer") },
      recordedAt: at,
      version: 2,
      withdrawn: false,
    } as const;
    const sheet = render({
      decisions: [
        record,
        {
          ...record,
          id: GoalDecisionId.make("10000000-0000-4000-8000-000000000002"),
          choice: "Allow everyone",
          withdrawn: true,
        },
      ],
    });
    try {
      expect(sheet.count(record.choice)).toBe(0);
      sheet.expandGoal();
      expect(sheet.count(record.choice)).toBe(0);
      sheet.press("More");
      expect(sheet.count(record.choice)).toBe(1);
      expect(sheet.count(record.rationale)).toBe(2);
      expect(sheet.count("Allow everyone")).toBe(1);
      expect(sheet.count("Withdrawn")).toBe(1);
      expect(sheet.count("Version 2")).toBe(2);
    } finally {
      sheet.unmount();
    }
  });

  it("opens the user's own message behind a decision, and says when none backs one", () => {
    const decision = (id: number) =>
      ({
        id: GoalDecisionId.make(`10000000-0000-4000-8000-00000000000${id}`),
        kind: "product",
        choice: `Choice ${id}`,
        rationale: "Because",
        decidedBy: "user",
        recordedBy: { kind: "thread", environmentId, threadId: ThreadId.make("writer") },
        recordedAt: at,
        version: 1,
        withdrawn: false,
      }) as const;
    const thread = { environmentId, threadId: ThreadId.make("writer") };
    const messageId = MessageId.make("said");
    const message = { text: "Keep it wide", attachments: [], answers: [], thread, messageId };
    harness.sources = [
      { decisionId: decision(1).id, version: 1, state: "yours", message },
      { decisionId: decision(2).id, version: 1, state: "unnamed", message: null },
    ];
    harness.opened = [];
    const sheet = render({ decisions: [decision(1), decision(2)] });
    try {
      sheet.expandGoal();
      sheet.press("More");
      expect(sheet.count("Keep it wide")).toBe(1);
      expect(sheet.count("No message from you is named for this decision.")).toBe(1);
      sheet.press("Go to the message");
      expect(harness.opened).toEqual([[thread]]);
      expect(pendingThreadMessageJump("env-1:writer")).toBe(messageId);
    } finally {
      harness.sources = undefined;
      sheet.unmount();
    }
  });

  it("lists a flag tagged with the initiative once, apart from its goals' flags", () => {
    harness.cardsOn = [environmentId];
    const sheet = render();
    try {
      expect(sheet.count("F1 Launch email")).toBe(1);
      expect(sheet.count("F2 Notes draft")).toBe(0);
      sheet.expandGoal();
      expect(sheet.count("1 passage flagged for you")).toBe(1);
      sheet.press("More");
      expect(sheet.count("F1 Launch email")).toBe(1);
      expect(sheet.count("F2 Notes draft")).toBe(1);
    } finally {
      sheet.unmount();
    }
  });

  it("opens the exact approval a goal's thread waits on", () => {
    const threads = harness.threads;
    const thread = { environmentId, threadId: ThreadId.make("writer") };
    harness.threads = [
      {
        ...(threads[0] as object),
        hasPendingApprovals: true,
        source: {
          pendingRuntimeRequest: {
            id: "request-2",
            kind: "command",
            createdAt: DateTime.makeUnsafe(at),
          },
        },
      },
    ];
    const sheet = render({}, [
      { id: goalId, groupId: goalId, thread, relation: "member" },
    ] as never);
    try {
      const approval = [thread, { kind: "approval", id: "request-2" }];
      harness.opened = [];
      sheet.press("Review");
      expect(harness.opened).toEqual([approval]);
      sheet.expandGoal();
      sheet.press("Writer wants your approval");
      expect(harness.opened).toEqual([approval, approval]);
    } finally {
      harness.threads = threads;
      sheet.unmount();
    }
  });

  it("says that the user stopped the arc's lead", () => {
    const threads = harness.threads;
    const leadThread = { environmentId, threadId: ThreadId.make("writer") };
    harness.threads = [
      {
        ...(threads[0] as object),
        latestRun: { status: "interrupted", completedAt: "2026-12-09T01:00:01.000Z" },
        latestRunStoppedByUserAt: "2026-12-09T01:00:00.000Z",
      },
    ];
    const sheet = render({}, [], { leadThread });
    harness.threads = threads;
    const before = render({}, [], { leadThread });
    try {
      expect(sheet.count("Stopped by you")).toBe(1);
      expect(before.count("Stopped by you")).toBe(0);
    } finally {
      sheet.unmount();
      before.unmount();
    }
  });

  it("opens the exact task a goal's thread waits on", () => {
    const threads = harness.threads;
    const thread = { environmentId, threadId: ThreadId.make("writer") };
    harness.cardsOn = [environmentId];
    harness.threads = [
      {
        ...(threads[0] as object),
        waiting: [
          { kind: "task", ref: "T1", key: "task-1", title: "Rotate the key", state: "open" },
        ],
      },
    ];
    harness.opened = [];
    const sheet = render({}, [
      { id: goalId, groupId: goalId, thread, relation: "member" },
    ] as never);
    try {
      sheet.press("Open");
      expect(harness.opened).toEqual([[thread, { kind: "task", id: "task-1" }]]);
    } finally {
      harness.threads = threads;
      harness.cardsOn = [];
      sheet.unmount();
    }
  });

  it("shows no flags while waiting cards are off for the environment", () => {
    harness.cardsOn = [];
    const sheet = render();
    try {
      sheet.expandGoal();
      expect(sheet.count("Launch email")).toBe(0);
      expect(sheet.count("Notes draft")).toBe(0);
    } finally {
      sheet.unmount();
    }
  });

  it("answers with the full question, the proof still missing and one line for the rest", () => {
    harness.cardsOn = [environmentId];
    const writer = harness.threads[0] as { waiting: Array<unknown>; waitingCounts: object };
    const { waiting, waitingCounts } = writer;
    const title = "Which day should the launch email go…";
    writer.waiting = [
      { kind: "question", ref: "Q1", key: "q-1", title, state: "open", targetGroupId: goalId },
    ];
    writer.waitingCounts = { question: 1, task: 0 };
    harness.threads = [writer];
    const check = {
      kind: "test",
      version: 1,
      recordedBy: { kind: "user" },
      recordedAt: at,
      withdrawn: false,
    } as const;
    const sheet = render({
      notes: "The draft is written and reviewed. Then more.",
      notesEditedAt: at,
      checks: [
        {
          ...check,
          id: GoalCheckId.make(goalId),
          title: "Links work",
          status: "passed",
          revision: "aaaaaaaaaa",
        },
        { ...check, id: GoalCheckId.make(initiativeId), title: "Sent a test", status: "pending" },
      ],
    });
    try {
      sheet.expandGoal();
      expect(sheet.count(title)).toBe(1);
      expect(sheet.count("The draft is written and reviewed.")).toBe(1);
      expect(sheet.count("Then more.")).toBe(0);
      expect(sheet.count("1 of 2 checks passed")).toBe(1);
      expect(sheet.count("Sent a test")).toBe(1);
      expect(sheet.count("Links work")).toBe(0);
      harness.questions = [
        {
          id: "q-1",
          prompt: "Which day should the launch email go out?",
          options: [{ id: "a", label: "Tuesday", description: "" }],
          recommendedOptionIds: ["a"],
        },
      ];
      sheet.press("Show all 2 checks");
      expect(sheet.count("Links work")).toBe(1);
      expect(sheet.count("Passed · aaaaaaa")).toBe(1);
      sheet.expandGoal();
      sheet.expandGoal();
      expect(sheet.count("Which day should the launch email go out?")).toBe(1);
      expect(sheet.count("Suggested: Tuesday")).toBe(1);
      harness.opened = [];
      sheet.press("Which day should");
      expect(harness.opened).toEqual([
        [
          { environmentId, threadId: ThreadId.make("writer") },
          { kind: "question", id: "q-1" },
        ],
      ]);
    } finally {
      Object.assign(writer, { waiting, waitingCounts });
      harness.questions = undefined;
      sheet.unmount();
    }
  });
});
