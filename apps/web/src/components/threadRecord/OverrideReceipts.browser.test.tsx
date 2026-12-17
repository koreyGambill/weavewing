import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  ThreadId,
  WS_METHODS,
  type ThreadRecordActivityPage,
  type ThreadRecordEntry,
  type ThreadRecordReviseInput,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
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
import { openOverrideHistory } from "../decisions/decisionReveal";
import { useOverrideReceiptsStore } from "./overrideReceiptsStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  emitThreadShell,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";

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

async function mountThread(
  thread: ReturnType<typeof threadWithHistory>,
  others: ReadonlyArray<ReturnType<typeof threadWithHistory>> = [],
) {
  await using stack = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(1280, 800);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  useWaitingToolStore.setState(useWaitingToolStore.getInitialState());
  usePanelThreadScopes.setState(usePanelThreadScopes.getInitialState());
  useOverrideReceiptsStore.setState({ seenThrough: {} });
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
  using _activity = answerRpc(WS_METHODS.threadRecordActivity, () =>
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
  using _activity = answerRpc(WS_METHODS.threadRecordActivity, () =>
    Effect.succeed({
      items: [{ sequence: 6, entry: everywhere, current: everywhere }],
      next: null,
    }),
  );
  await using _app = await mountThread(thread);
  const block = page.getByRole("region", { name: "Override changes by agents" });
  await expect.element(block.getByText("All projects in this environment")).toBeVisible();
  await expect.element(block.getByText("Priority release run needs the runners")).toBeVisible();
  await expect.element(block.getByText(/^The agent in/)).toBeVisible();
  await expect.element(block.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
});

it("refuses Undo for a change a later revision replaced", async () => {
  const { thread, updated } = overrideThread("override-receipt-stale");
  using _activity = answerRpc(WS_METHODS.threadRecordActivity, () =>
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

it("dismisses the block on this device and keeps every change in Context's Overrides History", async () => {
  const { thread, before } = overrideThread("override-receipt-dismiss");
  using _activity = answerRpc(WS_METHODS.threadRecordActivity, () =>
    Effect.succeed({ items: [{ sequence: 2, entry: before, current: before }], next: null }),
  );
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () => Effect.succeed(emptyOverview));
  using _history = answerRpc(WS_METHODS.decisionsHistory, () =>
    Effect.succeed({ decisions: [], next: null }),
  );
  await using _app = await mountThread(thread);
  const block = page.getByRole("region", { name: "Override changes by agents" });
  await expect.element(block.getByText("Agent applied override")).toBeVisible();

  await block.getByRole("button", { name: "Dismiss override changes" }).click();
  await expect.element(block).not.toBeInTheDocument();
  expect(Object.values(useOverrideReceiptsStore.getState().seenThrough)).toEqual([2]);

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
  using _activity = answerRpc(WS_METHODS.threadRecordActivity, () =>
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
  using _activity = answerRpc(WS_METHODS.threadRecordActivity, () =>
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
  using _activity = answerRpc(WS_METHODS.threadRecordActivity, () =>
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
  const block = page.getByRole("region", { name: "Override changes by agents" });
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
  using _activity = answerRpc(WS_METHODS.threadRecordActivity, () =>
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
  const block = page.getByRole("region", { name: "Override changes by agents" });
  await expect.element(block.getByText("Release lead", { exact: true })).toBeVisible();
  await expect.element(block.getByText("Fix login", { exact: true })).toBeVisible();
  await expect.element(block.getByText("All projects in this environment")).toBeVisible();
});

it("refuses Undo once the override's end has passed", async () => {
  const { thread, before } = overrideThread("override-receipt-lapsed");
  const lapsed = { ...before, until: "2026-01-01T00:00:00.000Z" };
  using _activity = answerRpc(WS_METHODS.threadRecordActivity, () =>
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
  using _activity = answerRpc(WS_METHODS.threadRecordActivity, () =>
    Effect.sync((): ThreadRecordActivityPage => {
      reads++;
      return { items, next: null };
    }),
  );
  await using _app = await mountThread(thread, [lead]);
  await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
  const block = page.getByRole("region", { name: "Override changes by agents" });
  await expect.element(block).not.toBeInTheDocument();

  items = [{ sequence: 3, entry: change, current: change, actorThreadTitle: lead.title }];
  const next = threadWithHistory("override-receipt-idle-lead", 2);
  await act(() =>
    emitThreadShell({
      ...lead,
      runs: next.runs,
      items: next.items,
      shell: { latestRunCompletedAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z") },
    }),
  );
  await expect.element(block.getByText("Lead unblocked you")).toBeVisible();
  await expect.element(block.getByText(lead.title, { exact: true })).toBeVisible();
});
