import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId, type Decision, type ThreadRecordEntry } from "@weave/contracts";
import { AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { RecordPage } from "./recordEntries.logic";

const harness = vi.hoisted(() => ({
  registry: null as unknown as import("effect/reactivity").AtomRegistry.AtomRegistry,
  decisions: null as { decisions: ReadonlyArray<Partial<Decision>> } | null,
  decisionsPending: false,
  canRead: true,
  refreshDecisions: vi.fn(),
  /** Each page by its `after` cursor; "fail" fails it, absent leaves it loading. */
  pages: new Map<number, RecordPage | "fail">(),
  pageAtoms: new Map<number, unknown>(),
  reads: [] as Array<number>,
  shell: { recordDraftCount: 0, pendingDecisionCount: 0 },
  history: new Map<string, RecordPage>(),
  confirm: vi.fn((request: { onConfirm: () => void }) => request.onConfirm()),
  revise: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
  retire: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
}));

vi.mock("react-native", () => ({
  Pressable: ({ children, onPress }: { children: ReactNode; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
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
vi.mock("../../../state/atom-registry", () => ({
  get appAtomRegistry() {
    return harness.registry;
  },
}));
vi.mock("../../../state/session", () => ({ useEnvironmentScope: () => harness.canRead }));
vi.mock("../../../state/decisions", () => ({ decisionsList: () => "decisions" }));
vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: (atom: string | null) => ({
    data:
      atom === "decisions" && harness.decisions !== null
        ? { scopes: [], replaced: [], ...harness.decisions }
        : atom?.startsWith("history:")
          ? (harness.history.get(atom.slice("history:".length)) ?? { entries: [], next: null })
          : null,
    error: null,
    isPending: atom === "decisions" && harness.decisionsPending,
    refresh: atom === "decisions" ? harness.refreshDecisions : () => {},
  }),
}));
vi.mock("../../../state/thread-record", async () => {
  const { AsyncResult: Result, Atom: A } = await import("effect/reactivity");
  const allowed = A.make(true);
  return {
    threadRecordRead: ({ input }: { input: { after?: number; view?: string } }) => {
      if (input.view !== "current") return `history:${input.view}`;
      const after = input.after ?? 0;
      let atom = harness.pageAtoms.get(after);
      if (atom === undefined) {
        atom = A.make(() => {
          harness.reads.push(after);
          const page = harness.pages.get(after);
          return page === "fail"
            ? Result.fail(new Error("The record is offline."))
            : page === undefined
              ? Result.initial(true)
              : Result.success(page);
        });
        harness.pageAtoms.set(after, atom);
      }
      return atom;
    },
    threadRecordRevise: { permissionAtom: () => allowed, name: "revise" },
    threadRecordRetire: { permissionAtom: () => allowed, name: "retire" },
  };
});
vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand: (command: { name: string }) =>
    command.name === "revise" ? harness.revise : harness.retire,
}));
vi.mock("../decisions/DecisionCard", () => ({
  AwaitingDecisionCard: ({ decision }: { decision: Decision }) => <p>Card {decision.id}</p>,
  SettledDecisionRow: ({ decision }: { decision: Decision }) => (
    <p>
      Row {decision.id} {decision.state}
    </p>
  ),
}));

import { ThreadInstructions } from "./ThreadInstructions";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };

const entry = (position: number, state: ThreadRecordEntry["state"]): ThreadRecordEntry =>
  ({
    id: `00000000-0000-4000-8000-${String(position).padStart(12, "0")}`,
    threadId: ThreadId.make("chat"),
    kind: "instruction",
    label: `Entry ${position}`,
    text: `Text ${position}`,
    appliesTo: "this thread",
    revision: 3,
    position,
    author: state === "proposed" ? "agent" : "user",
    writtenAt: "2026-01-01T00:00:00.000Z",
    state,
  }) as ThreadRecordEntry;

const range = (from: number, to: number, state: ThreadRecordEntry["state"]) =>
  Array.from({ length: to - from + 1 }, (_, index) => entry(from + index, state));

async function render(recordDrafts: number, pendingDecisions = 0) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const draw = (drafts: number, decisions: number) =>
    act(async () => {
      harness.shell = { recordDraftCount: drafts, pendingDecisionCount: decisions };
      root.render(
        <RegistryContext.Provider value={harness.registry}>
          <ThreadInstructions threadRef={threadRef} />
        </RegistryContext.Provider>,
      );
    });
  await draw(recordDrafts, pendingDecisions);
  return { container, rerender: draw, unmount: () => act(async () => root.unmount()) };
}

const button = (container: HTMLElement, text: string, index = 0) =>
  [...container.querySelectorAll("button")].filter((item) => item.textContent === text)[index];

const shownLabels = (container: HTMLElement) =>
  [...container.textContent!.matchAll(/Standing instruction (Entry \d+)/g)].map(
    (match) => match[1],
  );

beforeEach(() => {
  harness.registry = AtomRegistry.make();
});

afterEach(() => {
  harness.registry.dispose();
  harness.decisions = null;
  harness.history.clear();
  harness.confirm.mockClear();
  harness.pages.clear();
  harness.pageAtoms.clear();
  harness.reads.length = 0;
  harness.revise.mockClear();
  harness.retire.mockClear();
  harness.decisionsPending = false;
  harness.canRead = true;
  harness.refreshDecisions.mockClear();
});

it("lists what applies in force and proposals apart, with past decisions only in history", async () => {
  harness.decisions = {
    decisions: [
      { id: "D-1", state: "awaiting", updatedAt: "a" },
      { id: "D-2", state: "confirmed", updatedAt: "b" },
      { id: "D-3", state: "withdrawn", updatedAt: "c" },
    ],
  };
  harness.pages.set(0, { entries: [entry(1, "proposed"), entry(2, "active")], next: null });
  harness.history.set("retired", { entries: [entry(3, "retired")], next: null });
  const { container, unmount } = await render(1, 1);
  try {
    const text = container.textContent!;
    expect(text.indexOf("In force")).toBeLessThan(text.indexOf("Row D-2 confirmed"));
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

it("withdraws an instruction in force only after the user confirms, at the revision shown", async () => {
  harness.decisions = { decisions: [] };
  harness.pages.set(0, { entries: [entry(2, "active")], next: null });
  harness.confirm.mockImplementationOnce(() => {});
  const { container, unmount } = await render(0);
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

it("says nothing applies and shows no Proposed section for a thread without instructions", async () => {
  harness.decisions = { decisions: [] };
  harness.pages.set(0, { entries: [], next: null });
  const { container, unmount } = await render(0);
  try {
    expect(container.textContent).toContain(
      "No standing instructions or decisions apply to this thread.",
    );
    expect(container.textContent).not.toContain("Proposed");
  } finally {
    await unmount();
  }
});

it("reads nothing and says so on a connection without the read scope", async () => {
  harness.canRead = false;
  const { container, unmount } = await render(2, 1);
  try {
    expect(harness.reads).toEqual([]);
    expect(container.textContent).toBe("This connection cannot read this thread's instructions.");
  } finally {
    await unmount();
  }
});

describe("paging through proposals", () => {
  it("loads the proposals that follow 24 confirmed entries", async () => {
    harness.decisions = { decisions: [] };
    harness.pages.set(0, { entries: range(1, 24, "active"), next: 24 });
    harness.pages.set(24, { entries: range(25, 27, "proposed"), next: null });
    const { container, unmount } = await render(3);
    try {
      expect(shownLabels(container)).toEqual([]);
      expect(container.textContent).toContain("3 more drafts not loaded yet.");
      await act(async () => button(container, "Load more")?.click());
      expect(shownLabels(container)).toEqual(["Entry 25", "Entry 26", "Entry 27"]);
      expect(button(container, "Load more")).toBeUndefined();
    } finally {
      await unmount();
    }
  });

  it("reaches all 50 proposals across mixed pages", async () => {
    harness.decisions = { decisions: [] };
    harness.pages.set(0, {
      entries: [...range(1, 20, "active"), ...range(21, 24, "proposed")],
      next: 24,
    });
    harness.pages.set(24, {
      entries: [...range(25, 28, "active"), ...range(29, 48, "proposed")],
      next: 48,
    });
    harness.pages.set(48, { entries: range(49, 72, "proposed"), next: 72 });
    harness.pages.set(72, { entries: range(73, 74, "proposed"), next: null });
    const { container, unmount } = await render(50);
    try {
      expect(container.textContent).toContain("46 more drafts not loaded yet.");
      for (let page = 0; page < 3; page += 1) {
        await act(async () => button(container, "Load more")?.click());
      }
      const labels = shownLabels(container);
      expect(labels).toHaveLength(50);
      expect(labels[0]).toBe("Entry 21");
      expect(labels.at(-1)).toBe("Entry 74");
      expect(button(container, "Load more")).toBeUndefined();
    } finally {
      await unmount();
    }
  });

  it("shows a failed page with Try again, which rereads it and keeps earlier pages", async () => {
    harness.decisions = { decisions: [] };
    harness.pages.set(0, { entries: range(1, 24, "proposed"), next: 24 });
    harness.pages.set(24, "fail");
    const { container, unmount } = await render(26);
    try {
      await act(async () => button(container, "Load more")?.click());
      expect(container.textContent).toContain("The record is offline.");
      expect(shownLabels(container)).toHaveLength(24);
      harness.pages.set(24, { entries: range(25, 26, "proposed"), next: null });
      await act(async () => button(container, "Try again")?.click());
      expect(container.textContent).not.toContain("The record is offline.");
      expect(shownLabels(container)).toHaveLength(26);
    } finally {
      await unmount();
    }
  });

  it("rejecting a proposal rereads every loaded page without skipping later ones", async () => {
    harness.decisions = { decisions: [] };
    harness.pages.set(0, {
      entries: [...range(1, 20, "active"), ...range(21, 24, "proposed")],
      next: 24,
    });
    harness.pages.set(24, { entries: range(25, 28, "proposed"), next: null });
    const { container, unmount } = await render(8);
    try {
      await act(async () => button(container, "Load more")?.click());
      expect(shownLabels(container)).toHaveLength(8);
      // The server drops Entry 21, so the first page now ends with Entry 25.
      harness.pages.set(0, {
        entries: [...range(1, 20, "active"), ...range(22, 25, "proposed")],
        next: 25,
      });
      await act(async () => button(container, "Reject")?.click());
      expect(harness.retire).toHaveBeenCalledWith({
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          id: entry(21, "proposed").id,
          expectedRevision: 3,
        },
      });
      expect(shownLabels(container)).toEqual(
        ["22", "23", "24", "25", "26", "27", "28"].map((n) => `Entry ${n}`),
      );
    } finally {
      await unmount();
    }
  });
});

it("confirms a draft with its own wording at the revision shown", async () => {
  harness.decisions = { decisions: [] };
  harness.pages.set(0, {
    entries: [{ ...entry(1, "proposed"), until: "2027-01-01T00:00:00Z" }],
    next: null,
  });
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

it("shows Loading while the first page is read", async () => {
  harness.decisions = { decisions: [] };
  const { container, unmount } = await render(2);
  try {
    expect(container.textContent).toContain("Loading…");
    expect(button(container, "Load more")).toBeUndefined();
  } finally {
    await unmount();
  }
});

describe("live updates", () => {
  it("shows Loading while decisions are read", async () => {
    harness.decisionsPending = true;
    const { container, unmount } = await render(0, 2);
    try {
      expect(container.textContent).toContain("In force");
      expect(container.textContent).toContain("Loading…");
    } finally {
      await unmount();
    }
  });

  it("lists a proposal that arrives while the sheet is open, with every page already read", async () => {
    harness.decisions = { decisions: [] };
    harness.pages.set(0, { entries: [entry(1, "proposed")], next: null });
    const { container, rerender, unmount } = await render(1);
    try {
      expect(shownLabels(container)).toEqual(["Entry 1"]);
      harness.pages.set(0, { entries: [entry(1, "proposed"), entry(2, "proposed")], next: null });
      await rerender(2, 0);
      expect(shownLabels(container)).toEqual(["Entry 1", "Entry 2"]);
    } finally {
      await unmount();
    }
  });

  it("offers the next page when a new proposal lands past the pages read", async () => {
    harness.decisions = { decisions: [] };
    harness.pages.set(0, { entries: range(1, 24, "proposed"), next: null });
    const { container, rerender, unmount } = await render(24);
    try {
      expect(button(container, "Load more")).toBeUndefined();
      harness.pages.set(0, { entries: range(1, 24, "proposed"), next: 24 });
      harness.pages.set(24, { entries: [entry(25, "proposed")], next: null });
      await rerender(25, 0);
      await act(async () => button(container, "Load more")?.click());
      expect(shownLabels(container)).toHaveLength(25);
    } finally {
      await unmount();
    }
  });

  it("rereads decisions when the pending count changes, not on every render", async () => {
    harness.decisions = { decisions: [{ id: "D-1", state: "awaiting", updatedAt: "a" }] };
    const { rerender, unmount } = await render(0, 1);
    try {
      await rerender(0, 1);
      expect(harness.refreshDecisions).not.toHaveBeenCalled();
      await rerender(0, 2);
      expect(harness.refreshDecisions).toHaveBeenCalledOnce();
    } finally {
      await unmount();
    }
  });
});
