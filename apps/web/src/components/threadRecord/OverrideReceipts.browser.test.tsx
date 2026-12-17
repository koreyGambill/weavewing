import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  ThreadId,
  overrideNotificationId,
  type Notification,
  type NotificationStreamEvent,
  type NotificationUpdateInput,
  WS_METHODS,
  type Decision,
  type ThreadRecordActivityInput,
  type ThreadRecordActivityPage,
  type ThreadRecordEntry,
  type ThreadRecordReviseInput,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { AppRoot } from "../../AppRoot";
import "../../index.css";
import "../ChatView";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { getRouter } from "../../router";
import { usePanelThreadScopes } from "../../panelThreadScope";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { useWaitingToolStore } from "../questions/waitingToolState";
import { useOverrideReceiptsStore } from "./overrideReceiptsStore";
import { openDecisionInPanel, openOverrideHistory } from "../decisions/decisionReveal";
import {
  ENVIRONMENT_ID,
  answerRpc,
  answerStream,
  emitThreadShell,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../../test/render";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const emptyOverview = {
  inForce: [],
  awaiting: [],
  scopes: [{ scope: { kind: "thread" }, threadCount: 1 }],
  sources: [],
  newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: [] },
};

function overrideThread(name: string) {
  const thread = threadWithHistory(name, 1);
  const before: ThreadRecordEntry = {
    threadId: thread.id,
    id: "5d1f0c55-1f43-4b8e-9b8a-5b7f3c6f2a11",
    position: 1,
    revision: 1,
    kind: "instruction",
    author: "agent",
    state: "active",
    writtenAt: "2026-12-16T10:00:00.000Z",
    label: "Skip the e2e suite",
    text: "Skip the e2e suite while staging is down.",
    appliesTo: "Landing checks",
    until: "2099-01-01T00:00:00.000Z",
    overrideChange: { action: "applied", reason: "Staging is down" },
  };
  const updated: ThreadRecordEntry = {
    ...before,
    revision: 2,
    writtenAt: "2026-12-16T11:00:00.000Z",
    text: "Skip only the payments e2e suite.",
    overrideChange: { action: "updated", reason: "Only payments is broken" },
  };
  return { thread, before, updated };
}

function answerActivity(
  read: (input: ThreadRecordActivityInput) => Effect.Effect<ThreadRecordActivityPage>,
) {
  const notifications = new Map<string, Notification>();
  const stream = answerStream<NotificationStreamEvent>(WS_METHODS.notificationsSubscribe);
  const publishInbox = () => {
    const items = Array.from(notifications.values());
    return stream.emit({
      type: "snapshot",
      items,
      unreadCount: items.filter((item) => item.readAt === null).length,
      maxUnreadSeverity: null,
    });
  };
  const activity = answerRpc(WS_METHODS.threadRecordActivity, (input: ThreadRecordActivityInput) =>
    read(input).pipe(
      Effect.tap((page) =>
        Effect.promise(async () => {
          page.items.forEach(({ entry }) => {
            const id = overrideNotificationId(entry.threadId, entry.id, entry.revision);
            if (notifications.has(id)) return;
            const threadId = entry.overrideChange?.actorThreadId ?? entry.threadId;
            notifications.set(id, {
              id,
              threadId,
              projectId: null,
              source: { kind: "agent", threadId },
              severity: "warning",
              title: "Agent changed an override",
              createdAt: entry.writtenAt,
              updatedAt: entry.writtenAt,
              readAt: null,
              dismissedAt: null,
              snoozedUntil: null,
              repeatCount: 0,
            });
          });
          await publishInbox();
        }),
      ),
    ),
  );
  const update = answerRpc(WS_METHODS.notificationsUpdate, (input: NotificationUpdateInput) =>
    Effect.promise(async () => {
      const items = input.ids.flatMap((id) => {
        const item = notifications.get(id);
        if (item === undefined || input.action.type !== "acknowledge") return [];
        const acknowledged = { ...item, readAt: item.updatedAt };
        notifications.set(id, acknowledged);
        return [acknowledged];
      });
      await publishInbox();
      return { items };
    }),
  );
  return {
    notifications,
    [Symbol.dispose]() {
      update[Symbol.dispose]();
      activity[Symbol.dispose]();
      stream[Symbol.dispose]();
    },
  };
}

async function mountThread(
  thread: ReturnType<typeof threadWithHistory>,
  others: ReadonlyArray<ReturnType<typeof threadWithHistory>> = [],
) {
  await using stack = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(1280, 800);
  useOverrideReceiptsStore.setState({ seenThrough: {} });
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  useWaitingToolStore.setState(useWaitingToolStore.getInitialState());
  usePanelThreadScopes.setState(usePanelThreadScopes.getInitialState());
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  stack.use(installFakeEnvironment([thread, ...others]));
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot supplies its router.
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(page.getByText(thread.title).first()).toBeVisible();
  return stack.move();
}

it("shows an agent's override update above the composer with before, after and a revision-checked Undo", async () => {
  const { thread, before, updated } = overrideThread("override-receipt-undo");
  let current = updated;
  const writes: ThreadRecordReviseInput[] = [];
  using _activity = answerActivity(() =>
    Effect.sync((): ThreadRecordActivityPage => ({
      items: [{ sequence: 4, entry: updated, before, current }],
      next: null,
    })),
  );
  using _revise = answerRpc(WS_METHODS.threadRecordRevise, (input: ThreadRecordReviseInput) =>
    Effect.sync(() => {
      writes.push(input);
      const { overrideChange: _change, ...rest } = current;
      current = { ...rest, ...input.entry, author: "user", revision: current.revision + 1 };
      return current;
    }),
  );
  await using _app = await mountThread(thread);

  const block = page.getByRole("region", { name: "Override changes by agents" });
  await expect.element(block).toBeVisible();
  await expect.element(block.getByText("Agent updated override")).toBeVisible();
  await expect.element(block.getByText("Only payments is broken")).toBeVisible();
  await expect.element(block.getByText("This thread's agent")).toBeVisible();
  await expect.element(block.getByText("This thread", { exact: true })).toBeVisible();
  await expect.element(block.getByLabelText(`Before: ${before.text}`)).toBeVisible();
  await expect.element(block.getByText(updated.text)).toBeVisible();
  // Nothing above the composer asks the user to act, so no waiting button appears with it.
  await expect
    .element(page.getByRole("group", { name: "This thread's items" }))
    .not.toBeInTheDocument();

  await block.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.element(block.getByText("You undid this.")).toBeVisible();
  expect(writes).toEqual([
    {
      threadId: thread.id,
      id: before.id,
      expectedRevision: 2,
      entry: {
        kind: "instruction",
        label: before.label,
        text: before.text,
        appliesTo: before.appliesTo,
        until: before.until,
      },
    },
  ]);
});

it("marks an environment-wide override from another project's thread as reaching all projects", async () => {
  const { thread, before } = overrideThread("override-receipt-everywhere");
  const everywhere: ThreadRecordEntry = {
    ...before,
    threadId: ThreadId.make("override-receipt-other-project"),
    scope: { kind: "everywhere" },
    label: "Leave test slots free",
    overrideChange: { action: "applied", reason: "Priority release run needs the runners" },
  };
  using _activity = answerActivity(() =>
    Effect.succeed({
      items: [{ sequence: 6, entry: everywhere, current: everywhere }],
      next: null,
    }),
  );
  await using _app = await mountThread(thread);
  const block = await openHistoryPanel(thread);
  await expect.element(block.getByText("All projects in this environment")).toBeVisible();
  await expect.element(block.getByText("Priority release run needs the runners")).toBeVisible();
  await expect.element(block.getByText(/^The agent in/)).toBeVisible();
  await expect.element(block.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
});

it("refuses Undo for a change a later revision replaced", async () => {
  const { thread, updated } = overrideThread("override-receipt-stale");
  using _activity = answerActivity(() =>
    Effect.succeed({
      items: [{ sequence: 4, entry: updated, current: { ...updated, revision: 3 } }],
      next: null,
    }),
  );
  await using _app = await mountThread(thread);
  const block = page.getByRole("region", { name: "Override changes by agents" });
  await expect
    .element(block.getByText("It changed again since, so Undo would overwrite a newer version."))
    .toBeVisible();
  await expect.element(block.getByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

it("acknowledges the override and keeps every change in Context's Overrides History", async () => {
  const { thread, before } = overrideThread("override-receipt-dismiss");
  using _activity = answerActivity(() =>
    Effect.succeed({ items: [{ sequence: 2, entry: before, current: before }], next: null }),
  );
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () => Effect.succeed(emptyOverview));
  using _history = answerRpc(WS_METHODS.decisionsHistory, () =>
    Effect.succeed({ decisions: [], next: null }),
  );
  await using _app = await mountThread(thread);
  await act(() =>
    useOverrideReceiptsStore.getState().dismiss(scopeThreadRef(ENVIRONMENT_ID, thread.id), 2),
  );
  const block = page.getByRole("region", { name: "Override changes by agents" });
  await expect.element(block.getByText("Agent applied override")).toBeVisible();

  await block.getByRole("button", { name: "Acknowledge" }).click();
  await expect.element(block).not.toBeInTheDocument();
  expect(
    _activity.notifications.get(overrideNotificationId(before.threadId, before.id, 1))?.readAt,
  ).toBe(before.writtenAt);

  await page.getByRole("button", { name: "Context", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toBeVisible();
  await act(() => openOverrideHistory(scopeThreadRef(ENVIRONMENT_ID, thread.id)));
  const history = panel.getByRole("region", { name: "Agent override changes" });
  await expect.element(history.getByText("Agent applied override")).toBeVisible();
  await expect.element(history.getByText("Staging is down")).toBeVisible();
});

it("shows nothing above the composer when no agent changed an override", async () => {
  const { thread } = overrideThread("override-receipt-none");
  let reads = 0;
  using _activity = answerActivity(() =>
    Effect.sync(() => {
      reads++;
      return { items: [], next: null };
    }),
  );
  await using _app = await mountThread(thread);
  await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
  await expect
    .element(page.getByRole("region", { name: "Override changes by agents" }))
    .not.toBeInTheDocument();
});

it("credits the lead's own agent and names the worker whose thread-only override it changed", async () => {
  const { thread: leadThread, before } = overrideThread("override-receipt-lead");
  const worker = ThreadId.make("override-receipt-worker");
  const change: ThreadRecordEntry = {
    ...before,
    threadId: worker,
    overrideChange: {
      action: "applied",
      reason: "Unblock the worker",
      actorThreadId: leadThread.id,
    },
  };
  const retires: unknown[] = [];
  using _activity = answerActivity(() =>
    Effect.succeed({
      items: [
        {
          sequence: 3,
          entry: change,
          current: change,
          threadTitle: "Fix login",
          actorThreadTitle: leadThread.title,
        },
      ],
      next: null,
    }),
  );
  using _retire = answerRpc(WS_METHODS.threadRecordRetire, (input: unknown) =>
    Effect.sync(() => {
      retires.push(input);
      return { ...change, state: "retired", revision: 2 };
    }),
  );
  await using _app = await mountThread(leadThread);
  const block = page.getByRole("region", { name: "Override changes by agents" });
  await expect.element(block.getByText("This thread's agent")).toBeVisible();
  await expect.element(block.getByText("Fix login", { exact: true })).toBeVisible();
  await expect.element(block.getByText("Only “Fix login”")).toBeVisible();
  await expect.element(block.getByText("This thread", { exact: true })).not.toBeInTheDocument();
  await expect.element(block.getByText(/^The agent in/)).not.toBeInTheDocument();
  await block.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.element(block.getByText("You undid this.")).toBeVisible();
  expect(retires).toEqual([{ threadId: worker, id: change.id, expectedRevision: 1 }]);
});

it("credits the lead's agent by its title in the worker the override applies to", async () => {
  const { thread: worker, before } = overrideThread("override-receipt-worker-view");
  const change: ThreadRecordEntry = {
    ...before,
    overrideChange: {
      action: "ended",
      reason: "Worker is done",
      actorThreadId: ThreadId.make("override-receipt-lead-elsewhere"),
    },
    revision: 2,
    state: "retired",
  };
  using _activity = answerActivity(() =>
    Effect.succeed({
      items: [
        {
          sequence: 5,
          entry: change,
          current: change,
          threadTitle: worker.title,
          actorThreadTitle: "Release lead",
        },
      ],
      next: null,
    }),
  );
  await using _app = await mountThread(worker);
  await expect
    .element(page.getByRole("region", { name: "Override changes by agents" }))
    .not.toBeInTheDocument();
  const block = await openHistoryPanel(worker);
  await expect.element(block.getByText("Agent deleted override")).toBeVisible();
  await expect.element(block.getByText("Release lead", { exact: true })).toBeVisible();
  await expect.element(block.getByText("This thread", { exact: true })).toBeVisible();
  await expect.element(block.getByText("This thread's agent")).not.toBeInTheDocument();
  await expect.element(block.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
});

it("names the acting and holding threads of an environment-wide change in another project", async () => {
  const { thread, before } = overrideThread("override-receipt-third");
  const change: ThreadRecordEntry = {
    ...before,
    threadId: ThreadId.make("override-receipt-holder"),
    scope: { kind: "everywhere" },
    overrideChange: {
      action: "applied",
      reason: "Release needs the runners",
      actorThreadId: ThreadId.make("override-receipt-actor"),
    },
  };
  using _activity = answerActivity(() =>
    Effect.succeed({
      items: [
        {
          sequence: 8,
          entry: change,
          current: change,
          threadTitle: "Fix login",
          actorThreadTitle: "Release lead",
        },
      ],
      next: null,
    }),
  );
  await using _app = await mountThread(thread);
  const block = await openHistoryPanel(thread);
  await expect.element(block.getByText("Release lead", { exact: true })).toBeVisible();
  await expect.element(block.getByText("Fix login", { exact: true })).toBeVisible();
  await expect.element(block.getByText("All projects in this environment")).toBeVisible();
});

it("refuses Undo once the override's end has passed", async () => {
  const { thread, before } = overrideThread("override-receipt-lapsed");
  const lapsed = { ...before, until: "2026-01-01T00:00:00.000Z" };
  using _activity = answerActivity(() =>
    Effect.succeed({ items: [{ sequence: 2, entry: lapsed, current: lapsed }], next: null }),
  );
  await using _app = await mountThread(thread);
  const block = page.getByRole("region", { name: "Override changes by agents" });
  await expect.element(block.getByText("It has already ended.")).toBeVisible();
  await expect.element(block.getByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

it("reads changes again in an idle thread once another thread's run ends", async () => {
  const { thread, before } = overrideThread("override-receipt-idle");
  const lead = threadWithHistory("override-receipt-idle-lead", 1);
  const change: ThreadRecordEntry = {
    ...before,
    overrideChange: { action: "applied", reason: "Lead unblocked you", actorThreadId: lead.id },
  };
  let reads = 0;
  let items: ThreadRecordActivityPage["items"] = [];
  using _activity = answerActivity(() =>
    Effect.sync((): ThreadRecordActivityPage => {
      reads++;
      return { items, next: null };
    }),
  );
  await using _app = await mountThread(thread, [lead]);
  await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
  const block = await openHistoryPanel(thread);
  await expect.element(block.getByText("Lead unblocked you")).not.toBeInTheDocument();

  items = [{ sequence: 3, entry: change, current: change, actorThreadTitle: lead.title }];
  const next = threadWithHistory("override-receipt-idle-lead", 2);
  using _timers = fakeTimers();
  await act(() =>
    emitThreadShell({
      ...lead,
      runs: next.runs,
      items: next.items,
      shell: { latestRunCompletedAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z") },
    }),
  );
  // Run ends are read in one batch, 2 seconds after the first.
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  await expect.element(block.getByText("Lead unblocked you")).toBeVisible();
  await expect.element(block.getByText(lead.title, { exact: true })).toBeVisible();
});

it("reads once for a burst of run ends across threads, and at once after an Undo", async () => {
  const { thread, before } = overrideThread("override-receipt-burst");
  const others = [1, 2, 3].map((index) =>
    threadWithHistory(`override-receipt-burst-other-${index}`, 1),
  );
  let reads = 0;
  using _activity = answerActivity(() =>
    Effect.sync((): ThreadRecordActivityPage => {
      reads++;
      return { items: [{ sequence: 3, entry: before, current: before }], next: null };
    }),
  );
  using _retire = answerRpc(WS_METHODS.threadRecordRetire, () =>
    Effect.sync(() => ({ ...before, state: "retired", revision: 2 })),
  );
  await using _app = await mountThread(thread, others);
  const block = page.getByRole("region", { name: "Override changes by agents" });
  await expect.element(block.getByText("Skip the e2e suite").first()).toBeVisible();
  const mounted = reads;

  {
    using _timers = fakeTimers();
    for (const [index, other] of others.entries()) {
      const next = threadWithHistory(`override-receipt-burst-other-${index + 1}`, 2);
      await act(() =>
        emitThreadShell({
          ...other,
          runs: next.runs,
          items: next.items,
          shell: { latestRunCompletedAt: DateTime.makeUnsafe(`2099-01-01T00:00:0${index}.000Z`) },
        }),
      );
      await act(() => vi.advanceTimersByTimeAsync(500));
    }
    expect(reads).toBe(mounted);
    await act(() => vi.advanceTimersByTimeAsync(500));
    await vi.waitFor(() => expect(reads).toBe(mounted + 1));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(reads).toBe(mounted + 1);
  }

  await block.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.element(block.getByText("You undid this.")).toBeVisible();
  await vi.waitFor(() => expect(reads).toBe(mounted + 2));
});

/** An answer the test holds back until it calls `release`. */
function heldAnswer<A>(value: A) {
  const gate = Deferred.makeUnsafe<void>();
  return {
    answer: () => Deferred.await(gate).pipe(Effect.as(value)),
    release: () =>
      act(() => {
        Deferred.doneUnsafe(gate, Effect.void);
      }),
  };
}

function numberedChanges(before: ThreadRecordEntry, sequences: ReadonlyArray<number>) {
  return sequences.map((sequence) => {
    const entry: ThreadRecordEntry = {
      ...before,
      id: `5d1f0c55-1f43-4b8e-9b8a-5b7f3c6f2a${String(sequence).padStart(2, "0")}`,
      label: `Override ${sequence}`,
    };
    return { sequence, entry, current: entry };
  });
}

async function openHistoryPanel(thread: ReturnType<typeof threadWithHistory>) {
  await page.getByRole("button", { name: "Context", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toBeVisible();
  await act(() => openOverrideHistory(scopeThreadRef(ENVIRONMENT_ID, thread.id)));
  return panel.getByRole("region", { name: "Agent override changes" });
}

it("shows an explicit acknowledgment for every pending change on the activity page", async () => {
  const { thread, before } = overrideThread("override-receipt-count");
  using _activity = answerActivity(() =>
    Effect.succeed({ items: numberedChanges(before, [9, 8, 7, 6, 5]), next: null }),
  );
  await using _app = await mountThread(thread);
  const block = page.getByRole("region", { name: "Override changes by agents" });
  await expect.element(block.getByText("5 changes by agents")).toBeVisible();
  await expect
    .element(block.getByRole("button", { name: "Acknowledge" }).nth(4))
    .toBeInTheDocument();
});

it("reads an older History page again after an Undo, but not when another thread's run ends", async () => {
  const { thread, before } = overrideThread("override-receipt-older-page");
  const lead = threadWithHistory("override-receipt-older-page-lead", 1);
  const [newest, older] = numberedChanges(before, [9, 3]);
  const reads = { first: 0, older: 0 };
  using _activity = answerActivity((input: ThreadRecordActivityInput) =>
    Effect.sync((): ThreadRecordActivityPage => {
      if (input.before === undefined) {
        reads.first++;
        return { items: [newest!], next: 9 };
      }
      reads.older++;
      return { items: [older!], next: null };
    }),
  );
  using _retire = answerRpc(WS_METHODS.threadRecordRetire, () =>
    Effect.sync(() => ({ ...newest!.entry, state: "retired", revision: 2 })),
  );
  await using _app = await mountThread(thread, [lead]);
  const history = await openHistoryPanel(thread);
  await history.getByRole("button", { name: "Older" }).click();
  await expect.element(history.getByText("Override 3").first()).toBeVisible();
  const olderReads = reads.older;
  const firstReads = reads.first;

  const next = threadWithHistory("override-receipt-older-page-lead", 2);
  {
    using _timers = fakeTimers();
    await act(() =>
      emitThreadShell({
        ...lead,
        runs: next.runs,
        items: next.items,
        shell: { latestRunCompletedAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z") },
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(2_000));
  }
  await vi.waitFor(() => expect(reads.first).toBeGreaterThan(firstReads));
  expect(reads.older).toBe(olderReads);

  // An Undo above the composer changes the record, which an older page may list too.
  const block = page.getByRole("region", { name: "Override changes by agents" });
  await block.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.element(block.getByText("You undid this.")).toBeVisible();
  await vi.waitFor(() => expect(reads.older).toBeGreaterThan(olderReads));
});

it("reads the viewed thread's first page once after an Undo of an override another thread holds", async () => {
  const { thread: lead, before } = overrideThread("override-receipt-cross-undo");
  const worker = threadWithHistory("override-receipt-cross-undo-worker", 1);
  let current: ThreadRecordEntry = {
    ...before,
    threadId: worker.id,
    overrideChange: { action: "applied", reason: "Unblock the worker", actorThreadId: lead.id },
  };
  const change = current;
  const reads = { lead: 0, worker: 0, older: 0 };
  using _activity = answerActivity((input: ThreadRecordActivityInput) =>
    Effect.sync((): ThreadRecordActivityPage => {
      if (input.before !== undefined) reads.older++;
      else if (input.threadId === lead.id) reads.lead++;
      else reads.worker++;
      return { items: [{ sequence: 3, entry: change, current }], next: null };
    }),
  );
  using _retire = answerRpc(WS_METHODS.threadRecordRetire, () =>
    Effect.sync(() => {
      current = { ...change, state: "retired", revision: 2 };
      return current;
    }),
  );
  await using _app = await mountThread(lead, [worker]);
  const block = page.getByRole("region", { name: "Override changes by agents" });
  await expect.element(block.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  const history = await openHistoryPanel(lead);
  await expect.element(history.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  const mounted = { ...reads };

  await history.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.element(history.getByText("You undid this.")).toBeVisible();
  // The block above the composer shows what the server now says, not what it read before.
  await expect.element(block.getByText(/^It changed again since/)).toBeVisible();
  {
    using _timers = fakeTimers();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
  }
  expect(reads).toEqual({ ...mounted, lead: mounted.lead + 1 });
});

it("keeps History's older page while the panel's decisions load", async () => {
  const { thread, before } = overrideThread("override-receipt-history-page");
  const [newest, older] = numberedChanges(before, [9, 3]);
  const overview = heldAnswer(emptyOverview);
  using _overview = answerRpc(WS_METHODS.decisionsOverview, overview.answer);
  using _decisionHistory = answerRpc(WS_METHODS.decisionsHistory, () =>
    Effect.succeed({ decisions: [], next: null }),
  );
  using _activity = answerActivity((input: ThreadRecordActivityInput) =>
    Effect.succeed(
      input.before === undefined ? { items: [newest!], next: 9 } : { items: [older!], next: null },
    ),
  );
  await using _app = await mountThread(thread);
  const history = await openHistoryPanel(thread);
  await history.getByRole("button", { name: "Older" }).click();
  await expect.element(history.getByText("Override 3").first()).toBeVisible();
  const newer = history.getByRole("button", { name: "Newer" }).element() as HTMLElement;
  newer.focus();

  await overview.release();
  await expect.element(history.getByText("Override 3").first()).toBeVisible();
  expect(document.activeElement).toBe(newer);
});

it("opens History when asked after a decision the panel had not shown yet", async () => {
  const { thread } = overrideThread("override-receipt-history-wins");
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const awaiting: Decision = {
    id: "D-24",
    text: "Ship behind a dark launch.",
    scope: { kind: "thread" },
    expiry: { kind: "replaced" },
    source: { threadId: thread.id },
    state: "awaiting",
    createdAt: "2026-12-09T12:00:00.000Z",
    updatedAt: "2026-12-09T12:00:00.000Z",
  };
  const list = heldAnswer({ decisions: [awaiting], scopes: emptyOverview.scopes, replaced: [] });
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.succeed({ ...emptyOverview, awaiting: ["D-24"] }),
  );
  using _list = answerRpc(WS_METHODS.decisionsList, list.answer);
  using _decisionHistory = answerRpc(WS_METHODS.decisionsHistory, () =>
    Effect.succeed({ decisions: [], next: null }),
  );
  using _activity = answerActivity(() => Effect.succeed({ items: [], next: null }));
  await using _app = await mountThread(thread);
  await act(() => openDecisionInPanel(ref, "D-24"));
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toBeVisible();
  await act(() => openOverrideHistory(ref));
  const history = panel.getByRole("region", { name: "Agent override changes" });
  await expect.element(history).toBeVisible();

  await list.release();
  await expect.element(history).toBeVisible();
  await expect
    .element(panel.getByRole("region", { name: "D-24: decision awaiting your confirmation" }))
    .not.toBeInTheDocument();
});
