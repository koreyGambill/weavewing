import {
  EnvironmentId,
  ThreadId,
  type ThreadRecordActivityPage,
  type ThreadRecordEntry,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  page: null as ThreadRecordActivityPage | null,
  canRead: true,
  refuseUndo: false,
  canWrite: true,
  /** A refresh is pending, so the cached page has no settled success behind it. */
  refreshing: false,
  preferencesLoaded: true,
  seen: {} as Readonly<Record<string, number>>,
  reads: [] as Array<unknown>,
  refreshes: [] as Array<unknown>,
  writes: [] as Array<{ name: string; input: unknown }>,
}));

vi.mock("react-native", () => ({
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  View: ({
    children,
    accessibilityLabel,
  }: {
    children: ReactNode;
    accessibilityLabel?: string;
  }) => <div aria-label={accessibilityLabel}>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@effect/atom-react", async () => {
  const { AsyncResult } = await import("effect/reactivity");
  return {
    useAtomValue: (atom: unknown) =>
      atom === "preferences"
        ? harness.preferencesLoaded
          ? AsyncResult.success({ overrideReceiptsSeenThrough: harness.seen })
          : AsyncResult.initial()
        : harness.canWrite,
    useAtomSet:
      () =>
      (update: {
        transform: (current: { overrideReceiptsSeenThrough?: Record<string, number> }) => {
          overrideReceiptsSeenThrough?: Readonly<Record<string, number>>;
        };
      }) => {
        harness.seen =
          update.transform({ overrideReceiptsSeenThrough: { ...harness.seen } })
            .overrideReceiptsSeenThrough ?? {};
      },
  };
});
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
vi.mock("../../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../../components/ui/Sheet", () => ({
  Sheet: (props: { title: string; children: ReactNode; onClose: () => void }) => (
    <section aria-label={props.title}>
      {props.children}
      <button type="button" onClick={props.onClose}>
        Close sheet
      </button>
    </section>
  ),
}));
vi.mock("../../../state/entities", () => ({
  useThreadShell: () => ({ title: "Planning" }),
}));
vi.mock("../../../state/preferences", () => ({
  mobilePreferencesAtom: "preferences",
  updateMobilePreferencesAtom: "update-preferences",
}));
vi.mock("../../../state/session", () => ({ useEnvironmentScope: () => harness.canRead }));
vi.mock("../../../state/thread-record", () => ({
  threadRecordActivity: (target: unknown) => target,
  threadRecordRetire: { permissionAtom: () => null, name: "retire" },
  threadRecordRevise: { permissionAtom: () => null, name: "revise" },
  threadRecordRestore: { permissionAtom: () => null, name: "restore" },
}));
vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) => {
    if (atom !== null) harness.reads.push(atom);
    const readAt = Date.parse("2026-12-16T12:00:00Z");
    return {
      data: atom === null ? null : harness.page,
      dataUpdatedAt: atom === null ? 0 : readAt,
      successResult: atom === null || harness.refreshing ? null : { timestamp: readAt },
      error: null,
      isPending: false,
      refresh: () => harness.refreshes.push(atom),
    };
  },
}));
vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand:
    (command: { name: string }) =>
    async ({ input }: { input: unknown }) => {
      harness.writes.push({ name: command.name, input });
      if (harness.refuseUndo)
        return { _tag: "Failure", cause: Cause.fail(new Error("Stale revision")) };
      return { _tag: "Success" };
    },
}));

import { OverrideActivityHistory, ThreadOverrideReceipts } from "./OverrideReceipts";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };

const applied = (fields: Partial<ThreadRecordEntry> = {}): ThreadRecordEntry => ({
  kind: "instruction",
  label: "Skip the e2e suite",
  text: "Skip the e2e suite while staging is down.",
  appliesTo: "Landing checks",
  until: "2099-01-01T00:00:00.000Z",
  id: "00000000-0000-4000-8000-000000000001",
  threadId: threadRef.threadId,
  revision: 1,
  position: 1,
  author: "agent",
  writtenAt: "2026-12-16T11:00:00.000Z",
  state: "active",
  overrideChange: { action: "applied", reason: "Staging is down" },
  ...fields,
});

async function render() {
  const container = document.createElement("div");
  const root = createRoot(container);
  const draw = () =>
    act(async () => {
      // The mocked permission hook has no subscription. Re-render the open sheet too.
      root.render(<ThreadOverrideReceipts threadRef={{ ...threadRef }} />);
    });
  await draw();
  return { container, rerender: draw, unmount: () => act(async () => root.unmount()) };
}

const button = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll("button")].find(
    (item) => item.getAttribute("aria-label") === label || item.textContent === label,
  );

afterEach(() => {
  harness.page = null;
  harness.canRead = true;
  harness.refuseUndo = false;
  harness.canWrite = true;
  harness.refreshing = false;
  harness.preferencesLoaded = true;
  harness.seen = {};
  harness.reads = [];
  harness.refreshes = [];
  harness.writes = [];
});

describe("ThreadOverrideReceipts", () => {
  it("shows an agent's applied override with why, scope and end, and undoes it by revision", async () => {
    const entry = applied();
    harness.page = { items: [{ sequence: 3, entry, current: entry }], next: null };
    const view = await render();
    const text = view.container.textContent ?? "";
    expect(text).toContain("Overrides · 1 change by an agent");
    expect(text).toContain("Agent applied override");
    expect(text).toContain("Why: Staging is down");
    expect(text).toContain("this thread's agent");
    expect(text).toContain("This thread");
    expect(text).toContain(entry.text);

    await act(async () =>
      button(view.container, "Undo: Agent applied override Skip the e2e suite")?.click(),
    );
    expect(harness.writes).toEqual([
      {
        name: "retire",
        input: { threadId: threadRef.threadId, id: entry.id, expectedRevision: 1 },
      },
    ]);
    expect(view.container.textContent).toContain("You undid this.");
    await view.unmount();
  });

  it("names another thread's project override and restores one an agent deleted", async () => {
    const ended = applied({
      threadId: ThreadId.make("planning"),
      revision: 2,
      state: "retired",
      scope: { kind: "project", projectId: "project-1" as never, label: "weavewing" },
      overrideChange: { action: "ended", reason: "Staging is back" },
    });
    harness.page = { items: [{ sequence: 5, entry: ended, current: ended }], next: null };
    const view = await render();
    expect(view.container.textContent).toContain("Agent deleted override");
    expect(view.container.textContent).toContain("the agent in Planning");
    expect(view.container.textContent).toContain("Project weavewing");
    await act(async () =>
      button(view.container, "Undo: Agent deleted override Skip the e2e suite")?.click(),
    );
    expect(harness.writes).toEqual([
      {
        name: "restore",
        input: { threadId: ThreadId.make("planning"), id: ended.id, expectedRevision: 2 },
      },
    ]);
    await view.unmount();
  });

  it("marks an environment-wide override from another project as reaching all projects", async () => {
    const everywhere = applied({
      threadId: ThreadId.make("planning"),
      scope: { kind: "everywhere" },
      label: "Leave test slots free",
      overrideChange: { action: "applied", reason: "Priority release run needs the runners" },
    });
    harness.page = { items: [{ sequence: 9, entry: everywhere, current: everywhere }], next: null };
    const view = await render();
    const text = view.container.textContent ?? "";
    expect(text).toContain("All projects in this environment");
    expect(text).toContain("the agent in Planning");
    expect(text).toContain("Why: Priority release run needs the runners");
    await act(async () =>
      button(view.container, "Undo: Agent applied override Leave test slots free")?.click(),
    );
    expect(harness.writes).toEqual([
      {
        name: "retire",
        input: { threadId: ThreadId.make("planning"), id: everywhere.id, expectedRevision: 1 },
      },
    ]);
    await view.unmount();
  });

  it("hides Undo without permission and for a change replaced since", async () => {
    const entry = applied();
    harness.page = {
      items: [
        { sequence: 4, entry, current: entry },
        { sequence: 2, entry, current: { ...entry, revision: 2 } },
      ],
      next: null,
    };
    harness.canWrite = false;
    const view = await render();
    expect(button(view.container, "Undo")).toBeUndefined();
    expect(view.container.textContent).toContain("This connection cannot change overrides.");
    expect(view.container.textContent).toContain(
      "It changed again since, so Undo would overwrite a newer version.",
    );
    await view.unmount();
  });

  it("dismisses through the newest change and renders nothing without changes", async () => {
    const entry = applied();
    harness.page = { items: [{ sequence: 7, entry, current: entry }], next: null };
    const view = await render();
    await act(async () => button(view.container, "Dismiss override changes")?.click());
    expect(harness.seen).toEqual({ "env:chat": 7 });
    await view.rerender();
    expect(view.container.textContent).toBe("");
    harness.page = { items: [], next: null };
    harness.seen = {};
    await view.rerender();
    expect(view.container.textContent).toBe("");
    await view.unmount();
  });

  it("reads nothing on a connection that cannot read the thread", async () => {
    harness.canRead = false;
    const view = await render();
    expect(harness.reads).toEqual([]);
    expect(view.container.textContent).toBe("");
    await view.unmount();
  });

  it("keeps a dismissal saved on the device after the app restarts, and History still lists it", async () => {
    const entry = applied();
    harness.page = { items: [{ sequence: 7, entry, current: entry }], next: null };
    harness.seen = { "env:chat": 7, "other-env:chat": 3 };
    const restarted = await render();
    expect(restarted.container.textContent).toBe("");
    await restarted.unmount();

    harness.seen = { "other-env:chat": 9 };
    const elsewhere = await render();
    expect(elsewhere.container.textContent).toContain("Agent applied override");
    await act(async () => button(elsewhere.container, "Dismiss override changes")?.click());
    expect(harness.seen).toEqual({ "other-env:chat": 9, "env:chat": 7 });
    await elsewhere.unmount();
  });

  it("shows nothing until saved dismissals load", async () => {
    const entry = applied();
    harness.page = { items: [{ sequence: 7, entry, current: entry }], next: null };
    harness.preferencesLoaded = false;
    const view = await render();
    expect(view.container.textContent).toBe("");
    await view.unmount();
  });

  it("opens History from the block, listing a change the user then dismissed", async () => {
    const entry = applied();
    harness.page = { items: [{ sequence: 7, entry, current: entry }], next: null };
    const view = await render();
    await act(async () => button(view.container, "Override change history")?.click());
    const sheet = view.container.querySelector('[aria-label="Override changes"]');
    expect(sheet?.textContent).toContain("Agent applied override");
    await act(async () => button(view.container, "Dismiss override changes")?.click());
    await view.rerender();
    expect(view.container.querySelector('[aria-label="Override changes by agents"]')).toBeNull();
    expect(view.container.querySelector('[aria-label="Override changes"]')?.textContent).toContain(
      "Why: Staging is down",
    );
    await act(async () => button(view.container, "Close sheet")?.click());
    expect(view.container.textContent).toBe("");
    await view.unmount();
  });

  it("credits the lead's agent in the worker and names the worker in the lead", async () => {
    const leadChange = applied({
      threadId: ThreadId.make("worker"),
      overrideChange: {
        action: "applied",
        reason: "Unblock the worker",
        actorThreadId: ThreadId.make("chat"),
      },
    });
    harness.page = {
      items: [
        {
          sequence: 4,
          entry: leadChange,
          current: leadChange,
          threadTitle: "Fix login",
          actorThreadTitle: "Release lead",
        },
      ],
      next: null,
    };
    const view = await render();
    const text = view.container.textContent ?? "";
    expect(text).toContain("By this thread's agent · on Fix login · Only “Fix login”");
    expect(text).not.toContain("the agent in");
    await act(async () =>
      button(view.container, "Undo: Agent applied override Skip the e2e suite")?.click(),
    );
    expect(harness.writes).toEqual([
      {
        name: "retire",
        input: { threadId: ThreadId.make("worker"), id: leadChange.id, expectedRevision: 1 },
      },
    ]);
    await view.unmount();

    const fromLead = applied({
      overrideChange: {
        action: "applied",
        reason: "Unblock the worker",
        actorThreadId: ThreadId.make("lead"),
      },
    });
    harness.page = {
      items: [
        {
          sequence: 4,
          entry: fromLead,
          current: fromLead,
          threadTitle: "Fix login",
          actorThreadTitle: "Release lead",
        },
      ],
      next: null,
    };
    const worker = await render();
    expect(worker.container.textContent).toContain("By the agent in Release lead · This thread");
    await worker.unmount();
  });

  it("names the acting and holding threads in another project after the lead ends it", async () => {
    const ended = applied({
      threadId: ThreadId.make("worker"),
      revision: 2,
      state: "retired",
      scope: { kind: "everywhere" },
      overrideChange: {
        action: "ended",
        reason: "Worker is done",
        actorThreadId: ThreadId.make("lead"),
      },
    });
    harness.page = {
      items: [
        {
          sequence: 6,
          entry: ended,
          current: ended,
          threadTitle: "Fix login",
          actorThreadTitle: "Release lead",
        },
      ],
      next: null,
    };
    const view = await render();
    expect(view.container.textContent).toContain(
      "By the agent in Release lead · on Fix login · All projects in this environment",
    );
    await act(async () =>
      button(view.container, "Undo: Agent deleted override Skip the e2e suite")?.click(),
    );
    expect(harness.writes).toEqual([
      {
        name: "restore",
        input: { threadId: ThreadId.make("worker"), id: ended.id, expectedRevision: 2 },
      },
    ]);
    await view.unmount();
  });

  it("refuses Undo once the override's end has passed", async () => {
    const lapsed = applied({ until: "2026-12-16T11:30:00.000Z" });
    harness.page = { items: [{ sequence: 3, entry: lapsed, current: lapsed }], next: null };
    const view = await render();
    expect(view.container.textContent).toContain("It has already ended.");
    expect(
      button(view.container, "Undo: Agent applied override Skip the e2e suite"),
    ).toBeUndefined();
    await view.unmount();
  });

  it("keeps refusing a lapsed Undo above the composer and in History while a refresh is pending", async () => {
    const lapsed = applied({ until: "2026-12-16T11:30:00.000Z" });
    harness.page = { items: [{ sequence: 3, entry: lapsed, current: lapsed }], next: null };
    harness.refreshing = true;
    const view = await render();
    await act(async () => button(view.container, "Override change history")?.click());
    const block = view.container.querySelector('[aria-label="Override changes by agents"]');
    const sheet = view.container.querySelector('[aria-label="Override changes"]');
    expect(block?.textContent).toContain("It has already ended.");
    expect(sheet?.textContent).toContain("It has already ended.");
    expect(
      button(view.container, "Undo: Agent applied override Skip the e2e suite"),
    ).toBeUndefined();
    await view.unmount();
  });

  it("hides open History and stops reading once the connection loses read access", async () => {
    const entry = applied();
    harness.page = { items: [{ sequence: 7, entry, current: entry }], next: null };
    const view = await render();
    await act(async () => button(view.container, "Override change history")?.click());
    const sheet = () => view.container.querySelector('[aria-label="Override changes"]');
    expect(sheet()?.textContent).toContain("Why: Staging is down");

    harness.canRead = false;
    harness.reads = [];
    await view.rerender();
    expect(harness.reads).toEqual([]);
    expect(sheet()?.textContent).toContain("This connection cannot read override changes.");
    expect(sheet()?.textContent).not.toContain("Why: Staging is down");
    await view.unmount();
  });

  it.each([false, true])(
    "refreshes activity from Thread Details after Undo (refused: %s)",
    async (refused) => {
      const entry = applied();
      harness.page = { items: [{ sequence: 7, entry, current: entry }], next: null };
      harness.refuseUndo = refused;
      const container = document.createElement("div");
      const root = createRoot(container);
      const refreshRecord = vi.fn();
      try {
        await act(async () =>
          root.render(<OverrideActivityHistory threadRef={threadRef} onChanged={refreshRecord} />),
        );
        await act(async () =>
          button(container, "Undo: Agent applied override Skip the e2e suite")?.click(),
        );
        expect(refreshRecord).toHaveBeenCalledOnce();
        expect(harness.refreshes).toEqual([
          { environmentId: threadRef.environmentId, input: { threadId: threadRef.threadId } },
        ]);
      } finally {
        await act(async () => root.unmount());
      }
    },
  );

  it("reads the first page once after an Undo in History", async () => {
    const entry = applied();
    harness.page = { items: [{ sequence: 7, entry, current: entry }], next: null };
    const view = await render();
    await act(async () => button(view.container, "Override change history")?.click());
    const sheet = view.container.querySelector('[aria-label="Override changes"]') as HTMLElement;
    await act(async () =>
      button(sheet, "Undo: Agent applied override Skip the e2e suite")?.click(),
    );
    expect(sheet.textContent).toContain("You undid this.");
    expect(harness.refreshes).toEqual([
      { environmentId: threadRef.environmentId, input: { threadId: threadRef.threadId } },
    ]);
    await view.unmount();
  });

  it("leaves an older History page to this client's write count after an Undo there", async () => {
    const entry = applied();
    harness.page = { items: [{ sequence: 7, entry, current: entry }], next: 7 };
    const view = await render();
    await act(async () => button(view.container, "Override change history")?.click());
    const sheet = view.container.querySelector('[aria-label="Override changes"]') as HTMLElement;
    await act(async () => button(sheet, "Older changes")?.click());
    await act(async () =>
      button(sheet, "Undo: Agent applied override Skip the e2e suite")?.click(),
    );
    expect(harness.refreshes).toEqual([
      { environmentId: threadRef.environmentId, input: { threadId: threadRef.threadId } },
    ]);
    await view.unmount();
  });

  it("counts the changes past the first three, and offers none when older ones were dismissed", async () => {
    const changes = (sequences: ReadonlyArray<number>) =>
      sequences.map((sequence) => {
        const entry = applied({ id: `00000000-0000-4000-8000-00000000000${sequence}` });
        return { sequence, entry, current: entry };
      });
    harness.page = { items: changes([9, 8, 7, 6, 5]), next: null };
    const all = await render();
    expect(button(all.container, "2 more in History")).toBeDefined();
    await all.unmount();

    harness.page = { items: changes([9, 8, 7]), next: 7 };
    harness.seen = { "env:chat": 6 };
    const dismissedOlder = await render();
    expect(dismissedOlder.container.textContent).toContain("3 changes by agents");
    expect(dismissedOlder.container.textContent).not.toContain("in History");
    await dismissedOlder.unmount();

    harness.seen = { "env:chat": 4 };
    const olderUnseen = await render();
    expect(button(olderUnseen.container, "More in History")).toBeDefined();
    await olderUnseen.unmount();
  });
});
