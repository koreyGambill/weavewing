import {
  EnvironmentId,
  overrideNotificationId,
  type NotificationId,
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
  queryError: null as string | null,
  connected: true,
  older: null as ThreadRecordActivityPage | null,
  acknowledged: new Set<NotificationId>(),
  legacy: false,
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
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => harness.canWrite }));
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
vi.mock("../../../state/server", () => ({
  serverEnvironment: {
    updateNotifications: { permissionAtom: () => null, name: "acknowledge" },
  },
}));
vi.mock("../../../state/session", () => ({ useEnvironmentScope: () => harness.canRead }));
vi.mock("../../../state/thread-record", () => ({
  threadRecordActivity: (target: unknown) => target,
  threadRecordRetire: { permissionAtom: () => null, name: "retire" },
  threadRecordRevise: { permissionAtom: () => null, name: "revise" },
  threadRecordRestore: { permissionAtom: () => null, name: "restore" },
}));
vi.mock("../../../state/presentation", () => ({
  useEnvironmentPresentation: () => ({
    presentation: { connection: { phase: harness.connected ? "connected" : "reconnecting" } },
  }),
}));
vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: (atom: { input: { pendingOnly?: boolean; before?: number } } | null) => {
    if (atom !== null) harness.reads.push(atom);
    const readAt = Date.parse("2026-12-16T12:00:00Z");
    const page =
      atom?.input.pendingOnly && atom.input.before !== undefined ? harness.older : harness.page;
    const pending = atom?.input.pendingOnly && !harness.legacy && page;
    return {
      data:
        atom === null
          ? null
          : pending
            ? {
                ...page,
                pendingOnly: true,
                items: page.items.filter(
                  ({ entry }) =>
                    !harness.acknowledged.has(
                      overrideNotificationId(entry.threadId, entry.id, entry.revision),
                    ),
                ),
              }
            : page,
      dataUpdatedAt: atom === null ? 0 : readAt,
      successResult: atom === null || harness.refreshing ? null : { timestamp: readAt },
      error: harness.queryError,
      isPending: harness.refreshing,
      refresh: () => harness.refreshes.push(atom),
    };
  },
}));
vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand:
    (command: { name: string }) =>
    async ({ input }: { input: { ids?: NotificationId[] } }) => {
      harness.writes.push({ name: command.name, input });
      if (harness.refuseUndo)
        return { _tag: "Failure", cause: Cause.fail(new Error("Stale revision")) };
      input.ids?.forEach((id) => harness.acknowledged.add(id));
      return { _tag: "Success" };
    },
}));

import * as Dialog from "../../../components/ui/Dialog";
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

async function render(history = false) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const draw = () =>
    act(async () => {
      // The mocked permission hook has no subscription. Re-render the open sheet too.
      root.render(
        history ? (
          <OverrideActivityHistory threadRef={{ ...threadRef }} />
        ) : (
          <ThreadOverrideReceipts threadRef={{ ...threadRef }} />
        ),
      );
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
  harness.queryError = null;
  harness.connected = true;
  harness.older = null;
  harness.acknowledged.clear();
  harness.legacy = false;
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
    const view = await render(true);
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
    const view = await render(true);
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

  it("acknowledges one revision and keeps a later change pending", async () => {
    const entry = applied();
    harness.page = { items: [{ sequence: 7, entry, current: entry }], next: null };
    const view = await render();
    await act(async () => button(view.container, "Acknowledge")?.click());
    expect(harness.writes).toEqual([
      {
        name: "acknowledge",
        input: {
          ids: [overrideNotificationId(entry.threadId, entry.id, 1)],
          action: { type: "acknowledge" },
        },
      },
    ]);
    await view.rerender();
    expect(view.container.textContent).toBe("");
    const later = { ...entry, revision: 2 };
    harness.page = { items: [{ sequence: 8, entry: later, current: later }], next: null };
    await view.rerender();
    expect(view.container.textContent).toContain("Agent applied override");
    await view.unmount();
  });

  it("pages to the 25th pending change and keeps it after a failed acknowledgment", async () => {
    const items = Array.from({ length: 25 }, (_, index) => {
      const entry = applied({ label: `Override ${index + 1}`, revision: index + 1 });
      return { sequence: 25 - index, entry, current: entry };
    });
    harness.page = { items: items.slice(0, 24), next: 2 };
    harness.older = { items: items.slice(24), next: null };
    const view = await render();
    expect(view.container.textContent).toContain("24 changes by agents on this page");
    expect(view.container.textContent).not.toContain("Override 25");
    await act(async () => button(view.container, "Older")?.click());
    expect(view.container.textContent).toContain("Override 25");
    expect(view.container.textContent).toContain("1 change by an agent on this page");
    harness.refuseUndo = true;
    await act(async () => button(view.container, "Acknowledge")?.click());
    expect(view.container.textContent).toContain("Override 25");
    expect(harness.acknowledged.size).toBe(0);
    expect(Dialog.alert).toHaveBeenCalledWith(
      "Could not acknowledge the override change",
      "Try again.",
    );
    harness.refuseUndo = false;
    await act(async () => button(view.container, "Acknowledge")?.click());
    expect(view.container.textContent).not.toContain("Override 25");
    expect(view.container.textContent).toContain("No pending changes on this page");
    harness.refreshing = true;
    await view.rerender();
    expect(view.container.textContent).not.toContain("No pending changes on this page");
    harness.refreshing = false;
    harness.queryError = "Unavailable";
    await view.rerender();
    expect(view.container.textContent).toContain("Could not load override changes.");
    expect(view.container.textContent).not.toContain("No pending changes on this page");
    harness.queryError = null;
    await act(async () => button(view.container, "Newer")?.click());
    expect(view.container.textContent).toContain("24 changes by agents");
    await view.unmount();
  });

  it("reports a failed read only while the computer is connected", async () => {
    harness.queryError = "Unavailable";
    harness.connected = false;
    const view = await render();
    expect(view.container.textContent).toBe("");
    harness.connected = true;
    await view.rerender();
    expect(view.container.textContent).toContain("Could not load override changes.");
    await view.unmount();
  });

  it("reads nothing on a connection that cannot read the thread", async () => {
    harness.canRead = false;
    const view = await render();
    expect(harness.reads).toEqual([]);
    expect(view.container.textContent).toBe("");
    await view.unmount();
  });

  it("keeps pre-upgrade changes in History only", async () => {
    const entry = applied();
    harness.page = { items: [{ sequence: 7, entry, current: entry }], next: null };
    harness.legacy = true;
    const composer = await render();
    expect(composer.container.textContent).toBe("");
    await composer.unmount();
    const history = await render(true);
    expect(history.container.textContent).toContain("Agent applied override");
    await history.unmount();
  });

  it("shows server-confirmed receipts without inbox items", async () => {
    const entry = applied();
    harness.page = {
      items: [{ sequence: 7, entry, current: entry }],
      next: null,
      pendingOnly: true,
    };
    const view = await render();
    expect(view.container.textContent).toContain("Agent applied override");
    await view.unmount();
  });

  it("opens History from the block, listing a change the user then acknowledged", async () => {
    const entry = applied();
    harness.page = { items: [{ sequence: 7, entry, current: entry }], next: null };
    const view = await render();
    await act(async () => button(view.container, "Override change history")?.click());
    const sheet = view.container.querySelector('[aria-label="Override changes"]');
    expect(sheet?.textContent).toContain("Agent applied override");
    await act(async () => button(view.container, "Acknowledge")?.click());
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
    expect(worker.container.textContent).toBe("");
    await worker.unmount();
    const history = await render(true);
    expect(history.container.textContent).toContain("By the agent in Release lead · This thread");
    await history.unmount();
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
    const view = await render(true);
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

  it("renders each pending change on the activity page", async () => {
    harness.page = {
      items: [9, 8, 7, 6, 5].map((sequence) => {
        const entry = applied({ id: `00000000-0000-4000-8000-00000000000${sequence}` });
        return { sequence, entry, current: entry };
      }),
      next: null,
    };
    const view = await render();
    expect(view.container.textContent).toContain("5 changes by agents");
    expect(
      [...view.container.querySelectorAll("button")].filter(
        (item) => item.textContent === "Acknowledge",
      ),
    ).toHaveLength(5);
    await view.unmount();
  });
});
