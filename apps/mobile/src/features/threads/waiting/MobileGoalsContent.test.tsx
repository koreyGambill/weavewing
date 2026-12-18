import {
  EnvironmentId,
  GroupId,
  GoalDecisionId,
  ProjectId,
  ThreadId,
  type Group,
  type GroupProjection,
} from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({ cardsOn: [] as Array<string>, threads: [] as Array<unknown> }));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: (props: { children?: ReactNode; onPress?: () => void }) => (
    <button type="button" onClick={props.onPress}>
      {props.children}
    </button>
  ),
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
}));
vi.mock("../../../state/waiting-scopes", () => ({ waitingCardsEnvironmentIdsAtom: {} }));
vi.mock("../useDismissThenOpenThread", () => ({
  useDismissThenOpenThread: () => ({ open: true, onSheetClose: () => {}, openThread: () => {} }),
}));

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

function render(decisions?: Group["decisions"]) {
  const shown = decisions ? { ...goal, decisions } : goal;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <MobileGoalsSheet
        goals={{
          kind: "lead",
          initiatives: [initiative],
          goals: [shown],
          environmentId,
          projection: { ...projection, groups: [initiative, shown] },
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
  return { count, expandGoal, unmount: () => act(() => root.unmount()) };
}

describe("MobileGoalsSheet", () => {
  it("shows current decisions with their reasons in the expanded goal", () => {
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
    const sheet = render([
      record,
      {
        ...record,
        id: GoalDecisionId.make("10000000-0000-4000-8000-000000000002"),
        choice: "Allow everyone",
        withdrawn: true,
      },
    ]);
    try {
      expect(sheet.count(record.choice)).toBe(0);
      sheet.expandGoal();
      expect(sheet.count(record.choice)).toBe(1);
      expect(sheet.count(record.rationale)).toBe(1);
      expect(sheet.count("Allow everyone")).toBe(0);
      expect(sheet.count("Version 2")).toBe(1);
    } finally {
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
      expect(sheet.count("F1 Launch email")).toBe(1);
      expect(sheet.count("F2 Notes draft")).toBe(1);
    } finally {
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
});
