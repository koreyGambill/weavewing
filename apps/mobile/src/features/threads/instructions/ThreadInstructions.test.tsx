import {
  EnvironmentId,
  ThreadId,
  type Decision,
  type DecisionOverview,
  type ThreadRecordEntry,
  type ThreadRecordPage,
} from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  overview: null as Partial<DecisionOverview> | null,
  decisions: null as { decisions: ReadonlyArray<Partial<Decision>> } | null,
  history: new Map<string, ThreadRecordPage>(),
  pending: new Set<string>(),
  canRead: true,
  reads: [] as Array<string>,
  refreshed: [] as Array<string>,
  shell: { recordDraftCount: 0, pendingDecisionCount: 0 },
  confirm: vi.fn((request: { onConfirm: () => void }) => request.onConfirm()),
  revise: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
  retire: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
}));

vi.mock("react-native", () => ({
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children: ReactNode;
    onPress: () => void;
    accessibilityLabel?: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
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
  Button: ({
    label,
    onPress,
    disabled,
    accessibilityLabel,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../../components/ui/Dialog", () => ({
  alert: vi.fn(),
  confirm: (request: { onConfirm: () => void }) => harness.confirm(request),
}));
vi.mock("../../../state/entities", () => ({ useThreadShell: () => harness.shell }));
vi.mock("../../../state/session", () => ({ useEnvironmentScope: () => harness.canRead }));
vi.mock("../../../state/decisions", () => ({
  decisionsList: () => "decisions",
  decisionsOverview: () => "overview",
}));
vi.mock("../../../state/thread-record", () => ({
  threadRecordAdd: { permissionAtom: () => null, name: "add" },
  threadRecordRead: ({ input }: { input: { view: string; after?: number } }) =>
    `history:${input.view}${!input.after ? "" : ":" + input.after}`,
  threadRecordRevise: { permissionAtom: () => null, name: "revise" },
  threadRecordRetire: { permissionAtom: () => null, name: "retire" },
}));
vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: (atom: string | null) => {
    if (atom !== null) harness.reads.push(atom);
    return {
      data:
        atom === "overview"
          ? harness.overview === null
            ? null
            : { inForce: [], sources: [], ...harness.overview }
          : atom === "decisions"
            ? harness.decisions === null
              ? null
              : { scopes: [], replaced: [], ...harness.decisions }
            : atom?.startsWith("history:")
              ? (harness.history.get(atom.slice("history:".length)) ?? {
                  entries: [],
                  next: null,
                })
              : null,
      error: null,
      isPending: atom !== null && harness.pending.has(atom),
      refresh: () => {
        if (atom !== null) harness.refreshed.push(atom);
      },
    };
  },
}));
vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand: (command: { name: string }) =>
    command.name === "revise" ? harness.revise : harness.retire,
}));
vi.mock("../decisions/DecisionCard", () => ({
  AwaitingDecisionCard: ({ decision }: { decision: Decision }) => <p>Card {decision.id}</p>,
  SettledDecisionRow: (props: { decision: Decision; inheritedFrom?: string }) => (
    <p>
      Row {props.decision.id} {props.decision.state}
      {props.inheritedFrom === undefined ? "" : ` from ${props.inheritedFrom}`}
    </p>
  ),
}));

vi.mock("./AddOverrideCard", () => ({
  AddOverrideCard: ({ onClose }: { onClose: () => void }) => (
    <button type="button" onClick={onClose}>
      Close add form
    </button>
  ),
}));
vi.mock("./OverrideReceipts", () => ({
  OverrideActivityHistory: () => <p>Agent override changes</p>,
}));

import { ThreadInstructions } from "./ThreadInstructions";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };

const entry = (
  position: number,
  state: ThreadRecordEntry["state"],
  threadId = "chat",
): ThreadRecordEntry =>
  ({
    id: `00000000-0000-4000-8000-${String(position).padStart(12, "0")}`,
    threadId: ThreadId.make(threadId),
    kind: "instruction",
    label: `Entry ${position}`,
    text: `Text ${position}`,
    appliesTo: threadId === "chat" ? "this thread" : "this project",
    revision: 3,
    position,
    author: state === "proposed" ? "agent" : "user",
    writtenAt: "2026-01-01T00:00:00.000Z",
    state,
  }) as ThreadRecordEntry;

const decision = (id: string, state: Decision["state"], source = "chat") =>
  ({ id, state, updatedAt: "a", source: { threadId: ThreadId.make(source) } }) as Decision;

const overviewWith = (
  inForce: ReadonlyArray<Decision>,
  record: {
    inForce?: ReadonlyArray<ThreadRecordEntry>;
    proposed?: ReadonlyArray<ThreadRecordEntry>;
  },
): Partial<DecisionOverview> => ({
  inForce,
  sources: [{ threadId: ThreadId.make("planning"), title: "Planning", archived: false }],
  record: { inForce: record.inForce ?? [], proposed: record.proposed ?? [] },
});

async function render(recordDrafts = 0, pendingDecisions = 0) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const draw = (drafts: number, decisions: number) =>
    act(async () => {
      harness.shell = { recordDraftCount: drafts, pendingDecisionCount: decisions };
      root.render(<ThreadInstructions threadRef={threadRef} />);
    });
  await draw(recordDrafts, pendingDecisions);
  return { container, rerender: draw, unmount: () => act(async () => root.unmount()) };
}

const button = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent === text);

const shownLabels = (container: HTMLElement) =>
  [...container.textContent!.matchAll(/Standing instruction (Entry \d+)/g)].map(
    (match) => match[1],
  );

afterEach(() => {
  harness.overview = null;
  harness.decisions = null;
  harness.history.clear();
  harness.pending.clear();
  harness.canRead = true;
  harness.reads.length = 0;
  harness.refreshed.length = 0;
  harness.confirm.mockClear();
  harness.revise.mockClear();
  harness.retire.mockClear();
});

it("lists what applies in force and proposals apart, with past decisions only in history", async () => {
  harness.overview = overviewWith([decision("D-2", "confirmed")], {
    inForce: [entry(2, "active")],
    proposed: [entry(1, "proposed")],
  });
  harness.decisions = {
    decisions: [
      decision("D-1", "awaiting"),
      decision("D-2", "confirmed"),
      decision("D-3", "withdrawn"),
    ],
  };
  harness.history.set("retired", { entries: [entry(3, "retired")], next: null });
  const { container, unmount } = await render(1, 1);
  try {
    const text = container.textContent!;
    expect(text.indexOf("Permanent guidance")).toBeLessThan(text.indexOf("Row D-2 confirmed"));
    expect(text).toContain("Entry 2 Text 2");
    expect(text.indexOf("Proposed")).toBeLessThan(text.indexOf("Card D-1"));
    expect(shownLabels(container)).toEqual(["Entry 1"]);
    expect(text).not.toContain("D-3");
    expect(text).not.toContain("Entry 3");
    await act(async () => button(container, "Show history")?.click());
    expect(container.textContent).toContain("Row D-3 withdrawn");
    expect(container.textContent).toContain("Entry 3 Text 3");
    expect(container.textContent).toContain("Standing instruction · Withdrawn");
  } finally {
    await unmount();
  }
});

describe("rules from other threads", () => {
  it("lists project and workspace rules another thread recorded as in force here", async () => {
    harness.overview = overviewWith([decision("D-7", "confirmed", "planning")], {
      inForce: [entry(4, "active", "planning")],
    });
    harness.decisions = { decisions: [] };
    const { container, unmount } = await render();
    try {
      const text = container.textContent!;
      expect(text).toContain("Row D-7 confirmed from Planning");
      expect(text).toContain("Entry 4 Text 4");
      expect(text).toContain("Applies to this project · From Planning");
      expect(text).toContain("No overrides apply to this thread.");
    } finally {
      await unmount();
    }
  });

  it("offers no Withdraw on another thread's instruction, only on this thread's own", async () => {
    harness.overview = overviewWith([], {
      inForce: [entry(4, "active", "planning"), entry(5, "active")],
    });
    harness.decisions = { decisions: [] };
    const { container, unmount } = await render();
    try {
      expect(container.querySelector('button[aria-label="Withdraw Entry 4"]')).toBeNull();
      expect(container.querySelector('button[aria-label="Withdraw Entry 5"]')).not.toBeNull();
    } finally {
      await unmount();
    }
  });
});

it("lists dated guidance under Overrides with End now, above undated Permanent guidance", async () => {
  const ending = { ...entry(6, "active"), until: "2030-01-01T00:00:00.000Z" } as ThreadRecordEntry;
  const dated = {
    ...decision("D-9", "confirmed"),
    expiry: { kind: "date", at: "2030-01-01T00:00:00.000Z" },
  } as Decision;
  harness.overview = overviewWith([decision("D-2", "confirmed"), dated], {
    inForce: [entry(5, "active"), ending],
  });
  harness.decisions = { decisions: [] };
  const { container, unmount } = await render();
  try {
    const text = container.textContent!;
    const permanentAt = text.indexOf("Permanent guidance");
    expect(text.indexOf("Overrides")).toBeLessThan(text.indexOf("Row D-9 confirmed"));
    expect(text.indexOf("Row D-9 confirmed")).toBeLessThan(permanentAt);
    expect(text.indexOf("Entry 6 Text 6")).toBeLessThan(permanentAt);
    expect(container.querySelector('button[aria-label^="Override: Entry 6."]')).not.toBeNull();
    expect(text).toContain("Override · ");
    expect(permanentAt).toBeLessThan(text.indexOf("Row D-2 confirmed"));
    expect(permanentAt).toBeLessThan(text.indexOf("Entry 5 Text 5"));
    expect(text).not.toContain("No overrides apply");
    expect(container.querySelector('button[aria-label="End now Entry 6"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Withdraw Entry 6"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Withdraw Entry 5"]')).not.toBeNull();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="End now Entry 6"]')?.click(),
    );
    expect(harness.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "End “Entry 6” now?", confirmText: "End now" }),
    );
    expect(harness.retire).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, id: ending.id, expectedRevision: 3 },
    });
  } finally {
    await unmount();
  }
});

it("withdraws an instruction in force only after the user confirms, at the revision shown", async () => {
  harness.overview = overviewWith([], { inForce: [entry(2, "active")] });
  harness.decisions = { decisions: [] };
  harness.confirm.mockImplementationOnce(() => {});
  const { container, unmount } = await render();
  try {
    const withdraw = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Withdraw Entry 2"]',
    );
    await act(async () => withdraw?.click());
    expect(harness.confirm).toHaveBeenCalledOnce();
    expect(harness.retire).not.toHaveBeenCalled();
    await act(async () => withdraw?.click());
    expect(harness.retire).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, id: entry(2, "active").id, expectedRevision: 3 },
    });
  } finally {
    await unmount();
  }
});

it("rereads the open history when an instruction is withdrawn or a draft rejected", async () => {
  harness.overview = overviewWith([], {
    inForce: [entry(2, "active")],
    proposed: [entry(1, "proposed")],
  });
  harness.decisions = { decisions: [] };
  const { container, unmount } = await render(1);
  try {
    await act(async () => button(container, "Show history")?.click());
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Withdraw Entry 2"]')?.click(),
    );
    expect(harness.refreshed).toEqual(["overview", "history:retired"]);
    harness.refreshed.length = 0;
    await act(async () => button(container, "Reject")?.click());
    expect(harness.refreshed).toEqual(["overview", "history:retired"]);
  } finally {
    await unmount();
  }
});

it("rereads open history when another client retires an instruction in force", async () => {
  harness.overview = overviewWith([], { inForce: [entry(1, "active"), entry(2, "active")] });
  harness.decisions = { decisions: [] };
  const { container, rerender, unmount } = await render();
  try {
    await act(async () => button(container, "Show history")?.click());
    harness.overview = overviewWith([], { inForce: [entry(1, "active"), entry(2, "active")] });
    await rerender(0, 0);
    expect(harness.refreshed).toEqual([]);
    harness.overview = overviewWith([], { inForce: [entry(1, "active")] });
    harness.history.set("retired", { entries: [entry(2, "retired")], next: null });
    await rerender(0, 0);
    expect(harness.refreshed).toEqual(["history:retired", "history:expired"]);
  } finally {
    await unmount();
  }
});

it("says no overrides apply, without Permanent guidance or Proposed, for a thread with none", async () => {
  harness.overview = overviewWith([], {});
  harness.decisions = { decisions: [] };
  const { container, unmount } = await render();
  try {
    expect(container.textContent).toContain("No overrides apply to this thread.");
    expect(container.textContent).toContain("rare, temporary exception");
    expect(container.textContent).not.toContain("Permanent guidance");
    expect(container.textContent).not.toContain("Proposed");
    expect(harness.reads).not.toContain("history:current");
  } finally {
    await unmount();
  }
});

it("keeps current records reachable when an older overview omits them", async () => {
  harness.overview = { inForce: [] };
  harness.decisions = { decisions: [] };
  harness.history.set("current", { entries: [entry(1, "active")], next: 1 });
  harness.history.set("current:1", { entries: [entry(2, "proposed")], next: null });
  const { container, unmount } = await render(1);
  try {
    expect(container.textContent).toContain("Entry 1 Text 1");
    expect(container.textContent).not.toContain("No overrides apply");
    await act(async () => button(container, "Next instructions")?.click());
    expect(shownLabels(container)).toEqual(["Entry 2"]);
    expect(button(container, "Next instructions")).toBeUndefined();
    await act(async () => button(container, "Previous instructions")?.click());
    expect(container.textContent).toContain("Entry 1 Text 1");
  } finally {
    await unmount();
  }
});

it("reads nothing and says so on a connection without the read scope", async () => {
  harness.canRead = false;
  const { container, unmount } = await render(2, 1);
  try {
    expect(harness.reads).toEqual([]);
    expect(container.textContent).toBe("This connection cannot read this thread's overrides.");
  } finally {
    await unmount();
  }
});

it("confirms a draft with its own wording at the revision shown", async () => {
  harness.overview = overviewWith([], {
    proposed: [{ ...entry(1, "proposed"), until: "2027-01-01T00:00:00Z" }],
  });
  harness.decisions = { decisions: [] };
  const { container, unmount } = await render(1);
  try {
    await act(async () => button(container, "Confirm")?.click());
    expect(harness.revise).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        id: entry(1, "proposed").id,
        expectedRevision: 3,
        entry: {
          kind: "instruction",
          label: "Entry 1",
          text: "Text 1",
          appliesTo: "this thread",
          until: "2027-01-01T00:00:00Z",
        },
      },
    });
  } finally {
    await unmount();
  }
});

describe("live updates", () => {
  it("shows Loading while what applies is read", async () => {
    harness.pending.add("overview");
    harness.decisions = { decisions: [] };
    const { container, unmount } = await render();
    try {
      expect(container.textContent).toContain("Overrides");
      expect(container.textContent).toContain("Loading…");
    } finally {
      await unmount();
    }
  });

  it("rereads when a streamed count changes, not on every render", async () => {
    harness.overview = overviewWith([], {});
    harness.decisions = { decisions: [decision("D-1", "awaiting")] };
    const { rerender, unmount } = await render(0, 1);
    try {
      await rerender(0, 1);
      expect(harness.refreshed).toEqual([]);
      await rerender(0, 2);
      expect(harness.refreshed).toEqual(["overview", "decisions"]);
      harness.refreshed.length = 0;
      await rerender(1, 2);
      expect(harness.refreshed).toEqual(["overview"]);
    } finally {
      await unmount();
    }
  });
});

it("opens the Add override form from Overrides and closes it again", async () => {
  harness.overview = overviewWith([], {});
  harness.decisions = { decisions: [] };
  const { container, unmount } = await render();
  await act(async () => button(container, "Add override")!.click());
  expect(button(container, "Add override")!.disabled).toBe(true);
  await act(async () => button(container, "Close add form")!.click());
  expect(button(container, "Close add form")).toBeUndefined();
  expect(button(container, "Add override")!.disabled).toBe(false);
  await unmount();
});
