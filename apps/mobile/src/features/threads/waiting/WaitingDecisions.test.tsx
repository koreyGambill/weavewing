import { EnvironmentId, ThreadId, type Decision, type ThreadRecordEntry } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  decisions: null as { decisions: ReadonlyArray<Partial<Decision>> } | null,
  record: null as { entries: ReadonlyArray<ThreadRecordEntry> } | null,
  recordReads: [] as Array<unknown>,
  revise: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
  retire: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
  refreshRecord: vi.fn(),
}));

vi.mock("react-native", () => ({
  Pressable: ({ children, onPress }: { children: ReactNode; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../../state/decisions", () => ({ decisionsList: () => "decisions" }));
vi.mock("../../../state/thread-record", () => ({
  threadRecordRead: (key: unknown) => {
    harness.recordReads.push(key);
    return "record";
  },
  threadRecordRevise: { permissionAtom: () => "revise", name: "revise" },
  threadRecordRetire: { permissionAtom: () => "retire", name: "retire" },
}));
vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: (atom: string | null) => ({
    data:
      atom === "decisions" && harness.decisions !== null
        ? { scopes: [], replaced: [], ...harness.decisions }
        : atom === "record"
          ? harness.record
          : null,
    error: null,
    isPending: false,
    refresh: atom === "record" ? harness.refreshRecord : () => {},
  }),
}));
vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand: (command: { name: string }) =>
    command.name === "revise" ? harness.revise : harness.retire,
}));
vi.mock("../decisions/DecisionCard", () => ({
  AwaitingDecisionCard: ({ decision }: { decision: Decision }) => <p>Card {decision.id}</p>,
}));

import { WaitingDecisions } from "./WaitingDecisions";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };

const draft = (overrides: Partial<ThreadRecordEntry>): ThreadRecordEntry =>
  ({
    id: "00000000-0000-4000-8000-000000000001",
    threadId: ThreadId.make("chat"),
    kind: "instruction",
    label: "Use pnpm",
    text: "Run installs with pnpm.",
    appliesTo: "this thread",
    revision: 3,
    position: 1,
    author: "agent",
    writtenAt: "2026-01-01T00:00:00.000Z",
    state: "proposed",
    ...overrides,
  }) as ThreadRecordEntry;

async function render(recordDrafts: number) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(<WaitingDecisions threadRef={threadRef} recordDrafts={recordDrafts} />);
  });
  return { container, unmount: () => act(async () => root.unmount()) };
}

const button = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent === text);

afterEach(() => {
  harness.decisions = null;
  harness.record = null;
  harness.recordReads.length = 0;
  harness.revise.mockClear();
  harness.retire.mockClear();
  harness.refreshRecord.mockClear();
});

it("lists awaiting decisions and instruction drafts together, leaving settled ones out", async () => {
  harness.decisions = {
    decisions: [
      { id: "D-1", state: "awaiting", updatedAt: "a" },
      { id: "D-2", state: "confirmed", updatedAt: "b" },
    ],
  };
  harness.record = {
    entries: [draft({}), draft({ id: "00000000-0000-4000-8000-000000000002", state: "active" })],
  };
  const { container, unmount } = await render(1);
  try {
    expect(container.textContent).toContain("Decisions and instructions");
    expect(container.textContent).toContain("Card D-1");
    expect(container.textContent).not.toContain("Card D-2");
    expect(container.textContent).toContain("Standing instruction Use pnpm");
    expect(container.querySelectorAll("button")).toHaveLength(3);
  } finally {
    await unmount();
  }
});

it("does not read the thread record while the summary counts no drafts", async () => {
  harness.decisions = { decisions: [{ id: "D-1", state: "awaiting", updatedAt: "a" }] };
  const { container, unmount } = await render(0);
  try {
    expect(harness.recordReads).toEqual([]);
    expect(container.textContent).toContain("Card D-1");
  } finally {
    await unmount();
  }
});

it("renders nothing when nothing awaits review", async () => {
  harness.decisions = { decisions: [{ id: "D-2", state: "confirmed", updatedAt: "b" }] };
  const { container, unmount } = await render(0);
  try {
    expect(container.textContent).toBe("");
  } finally {
    await unmount();
  }
});

it("confirms a draft with its own wording at the revision shown", async () => {
  harness.decisions = { decisions: [] };
  harness.record = { entries: [draft({ until: "2027-01-01T00:00:00Z" })] };
  const { container, unmount } = await render(1);
  try {
    await act(async () => button(container, "Confirm")?.click());
    expect(harness.revise).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        id: "00000000-0000-4000-8000-000000000001",
        expectedRevision: 3,
        entry: {
          kind: "instruction",
          label: "Use pnpm",
          text: "Run installs with pnpm.",
          appliesTo: "this thread",
          until: "2027-01-01T00:00:00Z",
        },
      },
    });
    expect(harness.refreshRecord).toHaveBeenCalledOnce();
  } finally {
    await unmount();
  }
});

it("rejects a draft by retiring it at the revision shown", async () => {
  harness.decisions = { decisions: [] };
  harness.record = { entries: [draft({})] };
  const { container, unmount } = await render(1);
  try {
    await act(async () => button(container, "Reject")?.click());
    expect(harness.retire).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        id: "00000000-0000-4000-8000-000000000001",
        expectedRevision: 3,
      },
    });
    expect(harness.revise).not.toHaveBeenCalled();
  } finally {
    await unmount();
  }
});

it("says how many drafts the first page leaves out", async () => {
  harness.decisions = { decisions: [] };
  harness.record = { entries: [draft({})] };
  const { container, unmount } = await render(3);
  try {
    expect(container.textContent).toContain("2 more drafts not listed here.");
  } finally {
    await unmount();
  }
});
