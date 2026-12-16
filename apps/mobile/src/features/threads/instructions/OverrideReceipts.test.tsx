import {
  EnvironmentId,
  ThreadId,
  type ThreadRecordActivityPage,
  type ThreadRecordEntry,
} from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  page: null as ThreadRecordActivityPage | null,
  canRead: true,
  canWrite: true,
  seen: {} as Readonly<Record<string, number>>,
  reads: [] as Array<unknown>,
  writes: [] as Array<{ name: string; input: unknown }>,
}));

vi.mock("react-native", () => ({
  View: ({
    children,
    accessibilityLabel,
  }: {
    children: ReactNode;
    accessibilityLabel?: string;
  }) => <div aria-label={accessibilityLabel}>{children}</div>,
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => (atom === "seen" ? harness.seen : harness.canWrite),
  useAtomSet: () => (value: Readonly<Record<string, number>>) => {
    harness.seen = value;
  },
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
vi.mock("../../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../../state/entities", () => ({
  useThreadShell: () => ({ title: "Planning" }),
}));
vi.mock("../../../state/session", () => ({ useEnvironmentScope: () => harness.canRead }));
vi.mock("../../../state/thread-record", () => ({
  overrideReceiptsSeenThroughAtom: "seen",
  threadRecordActivity: (target: unknown) => target,
  threadRecordRetire: { permissionAtom: () => null, name: "retire" },
  threadRecordRevise: { permissionAtom: () => null, name: "revise" },
  threadRecordRestore: { permissionAtom: () => null, name: "restore" },
}));
vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) => {
    if (atom !== null) harness.reads.push(atom);
    return {
      data: atom === null ? null : harness.page,
      successResult: atom === null ? null : { timestamp: Date.parse("2026-12-16T12:00:00Z") },
      error: null,
      isPending: false,
      refresh: () => {},
    };
  },
}));
vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand:
    (command: { name: string }) =>
    async ({ input }: { input: unknown }) => {
      harness.writes.push({ name: command.name, input });
      return { _tag: "Success" };
    },
}));

import { ThreadOverrideReceipts } from "./OverrideReceipts";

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
      root.render(<ThreadOverrideReceipts threadRef={threadRef} />);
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
  harness.canWrite = true;
  harness.seen = {};
  harness.reads = [];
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
    expect(Object.values(harness.seen)).toEqual([7]);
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
});
