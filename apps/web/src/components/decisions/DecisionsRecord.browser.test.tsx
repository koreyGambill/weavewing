import { createMemoryHistory } from "@tanstack/react-router";
import {
  type Decision,
  type DecisionOverview,
  type DecisionScope,
  ProjectId,
  WS_METHODS,
  type ThreadRecordAddInput,
  type ThreadRecordEntry,
  ThreadRecordError,
  type ThreadRecordReadInput,
  type ThreadRecordRescopeInput,
  type ThreadRecordRetireInput,
  type ThreadRecordReviseInput,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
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
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { showContextInstructions } from "../../../test/contextInstructions";
import { toastManager } from "../ui/toast";
import { openPendingDecisions, openRecordEntryInPanel } from "./decisionReveal";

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

const project: DecisionScope = {
  kind: "project",
  projectId: ProjectId.make(PROJECT_ID),
  label: "Checkout",
};
const emptyPreview = {
  text: "",
  header: "",
  headerTokens: 0,
  estimatedTokens: 0,
  budget: { maxTokens: 2_000, estimatedTokens: 0 },
  entries: [],
};

function fixture(name: string) {
  const thread = threadWithHistory(name, 1);
  const base = {
    threadId: thread.id,
    revision: 1,
    author: "user",
    writtenAt: "2026-01-01T00:00:00.000Z",
    appliesTo: "Release work",
  } as const;
  const instruction: ThreadRecordEntry = {
    ...base,
    id: "a2b6f87b-f23d-4a59-a08e-ea84c688230d",
    position: 1,
    kind: "instruction",
    state: "active",
    label: "Release receipts",
    text: "Attach the receipts to every release note.",
  };
  const legacyDecision: ThreadRecordEntry = {
    ...base,
    id: "c8b28deb-1afe-4e9b-8847-64b159a96ae3",
    position: 2,
    kind: "decision",
    state: "active",
    label: "Old choice",
    text: "Ship on Tuesdays.",
  };
  const proposal: ThreadRecordEntry = {
    ...base,
    id: "5b8f0d55-8d0f-4a7e-9b5e-2a3c6f0d1e44",
    position: 3,
    kind: "instruction",
    author: "agent",
    state: "proposed",
    label: "Exact wording",
    text: "Quote the customer exactly. ".repeat(140).trim(),
  };
  const decision: Decision = {
    id: "D-4",
    text: "Use the staging database.",
    scope: { kind: "thread" },
    expiry: { kind: "replaced" },
    source: { threadId: thread.id },
    state: "confirmed",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const overview = (record: DecisionOverview["record"]): DecisionOverview => ({
    inForce: [decision],
    awaiting: [],
    scopes: [
      { scope: { kind: "thread" }, threadCount: 1 },
      { scope: project, threadCount: 6 },
      { scope: { kind: "everywhere" }, threadCount: 20 },
    ],
    sources: [],
    newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: [] },
    ...(record === undefined ? {} : { record }),
  });
  return { thread, instruction, legacyDecision, proposal, decision, overview };
}

async function mount(thread: ReturnType<typeof threadWithHistory>, width = 1280) {
  await using stack = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(width, 900);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  useWaitingToolStore.setState(useWaitingToolStore.getInitialState());
  usePanelThreadScopes.setState(usePanelThreadScopes.getInitialState());
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  stack.use(installFakeEnvironment([thread]));
  stack.use(answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview)));
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));
  const rail = screen.getByRole("button", { name: "Context", exact: true });
  await expect.element(rail).toBeVisible();
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  return { stack: stack.move(), rail, panel };
}

it("lists decisions and both record kinds in force, each named by its kind, with its full wording", async () => {
  const { thread, instruction, legacyDecision, overview } = fixture("record-in-force");
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.succeed(overview({ inForce: [instruction, legacyDecision], proposed: [] })),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null }),
  );
  const { stack, rail, panel } = await mount(thread);
  await using _app = stack;
  await rail.click();
  await showContextInstructions(panel);
  await expect
    .element(panel.getByText("2 decisions and 1 standing instruction apply", { exact: true }))
    .toBeVisible();
  const group = panel.getByRole("region", { name: "This thread" });
  await expect.element(group.getByText("3", { exact: true })).toBeVisible();
  await expect.element(group.getByRole("listitem", { name: "D-4, in force" })).toBeVisible();
  const row = group.getByRole("listitem", {
    name: "Standing instruction Release receipts, in force",
  });
  await expect.element(row.getByText(instruction.text)).toBeVisible();
  await expect.element(row.getByText("Covers Release work")).toBeVisible();
  await expect
    .element(group.getByRole("listitem", { name: "Decision Old choice, in force" }))
    .toBeVisible();
});

it("leaves a record proposal awaiting until the user confirms it, then sends its full wording", async () => {
  const { thread, proposal, overview } = fixture("record-proposal");
  expect(proposal.text.length).toBeGreaterThan(3_900);
  let entry = proposal;
  const writes: ThreadRecordReviseInput[] = [];
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.sync(() =>
      overview(
        entry.state === "proposed"
          ? { inForce: [], proposed: [entry] }
          : { inForce: [entry], proposed: [] },
      ),
    ),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null }),
  );
  using _revise = answerRpc(WS_METHODS.threadRecordRevise, (input: ThreadRecordReviseInput) =>
    Effect.sync(() => {
      writes.push(input);
      entry = { ...entry, ...input.entry, revision: 2, state: "active" };
      return entry;
    }),
  );
  const { stack, rail, panel } = await mount({ ...thread, shell: { recordDraftCount: 1 } });
  await using _app = stack;
  await rail.click();
  await showContextInstructions(panel);
  const card = panel.getByRole("group", {
    name: "Standing instruction Exact wording, awaiting your confirmation",
  });
  await expect.element(card).toBeVisible();
  expect(card.element().textContent).toContain(proposal.text);
  // An older server's notice points at the Thread record tab; this one lists the card instead.
  await expect.element(panel.getByText("1 proposed thread record entry")).not.toBeInTheDocument();
  expect(writes).toEqual([]);
  await card.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect
    .element(panel.getByRole("listitem", { name: "Standing instruction Exact wording, in force" }))
    .toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ id: proposal.id, expectedRevision: 1 });
  expect(writes[0]?.entry.text).toBe(proposal.text);
});

it("returns from History to pending proposals when a link to them opens the same panel", async () => {
  const { thread, proposal, overview } = fixture("review-again");
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.succeed(overview({ inForce: [], proposed: [proposal] })),
  );
  using _history = answerRpc(WS_METHODS.decisionsHistory, () =>
    Effect.succeed({ decisions: [], sources: [], next: null }),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null }),
  );
  const { stack, rail, panel } = await mount({
    ...thread,
    shell: { ...thread.shell, recordDraftCount: 1 },
  });
  await using _app = stack;
  await rail.click();
  await showContextInstructions(panel);
  const card = panel.getByRole("group", { name: /Exact wording, awaiting/ });
  await expect.element(card).toBeVisible();
  await panel.getByRole("button", { name: /^Instructions views:/ }).click();
  await page.getByRole("menuitemradio", { name: "History" }).click();
  await expect.element(card).not.toBeInTheDocument();
  act(() => openPendingDecisions({ environmentId: ENVIRONMENT_ID, threadId: thread.id }));
  await expect.element(card).toBeVisible();
});

it("discards a record proposal without applying it", async () => {
  const { thread, proposal, overview } = fixture("record-discard");
  let proposed = [proposal];
  const retired: ThreadRecordRetireInput[] = [];
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.sync(() => overview({ inForce: [], proposed })),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null }),
  );
  using _retire = answerRpc(WS_METHODS.threadRecordRetire, (input: ThreadRecordRetireInput) =>
    Effect.sync(() => {
      retired.push(input);
      proposed = [];
      return { ...proposal, revision: 2, state: "retired", retiredAs: "discarded" };
    }),
  );
  const { stack, rail, panel } = await mount(thread);
  await using _app = stack;
  await rail.click();
  await showContextInstructions(panel);
  const card = panel.getByRole("group", { name: /Exact wording, awaiting/ });
  await card.getByRole("button", { name: "Discard", exact: true }).click();
  await expect.element(card).not.toBeInTheDocument();
  expect(retired).toEqual([{ threadId: thread.id, id: proposal.id, expectedRevision: 1 }]);
});

it("widens a standing instruction only after the user accepts the reach, sending that count", async () => {
  const { thread, instruction, overview } = fixture("record-rescope");
  let entry = instruction;
  const moves: ThreadRecordRescopeInput[] = [];
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.sync(() => overview({ inForce: [entry], proposed: [] })),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null }),
  );
  using _rescope = answerRpc(WS_METHODS.threadRecordRescope, (input: ThreadRecordRescopeInput) =>
    Effect.sync(() => {
      moves.push(input);
      entry = { ...entry, revision: 2, scope: input.scope };
      return entry;
    }),
  );
  const { stack, rail, panel } = await mount(thread);
  await using _app = stack;
  await rail.click();
  await showContextInstructions(panel);
  const row = panel.getByRole("listitem", { name: /Release receipts, in force/ });
  await row.getByRole("button", { name: "Change scope", exact: true }).click();
  const form = row.getByRole("group", { name: "Change the scope of Release receipts" });
  await form.getByRole("combobox", { name: "Applies to" }).click();
  await page.getByRole("option", { name: /^Project Checkout/ }).click();
  const save = form.getByRole("button", { name: "Change scope", exact: true });
  await expect.element(save).toBeDisabled();
  expect(moves).toEqual([]);
  await form.getByRole("button", { name: "Widen to Project Checkout" }).click();
  await save.click();
  expect(moves).toEqual([
    {
      threadId: thread.id,
      id: instruction.id,
      expectedRevision: 1,
      scope: project,
      widening: { threadCount: 6 },
    },
  ]);
  await expect
    .element(
      panel
        .getByRole("region", { name: "Project Checkout" })
        .getByRole("listitem", { name: /Release receipts, in force/ }),
    )
    .toBeVisible();
});

it("adds a standing instruction of up to 4,000 characters through the thread record", async () => {
  const { thread, instruction, overview } = fixture("record-add");
  const added: ThreadRecordAddInput[] = [];
  let readsAfterAdd = 0;
  let inForce: ThreadRecordEntry[] = [];
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.sync(() => overview({ inForce, proposed: [] })),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.sync(() => {
      if (added.length) readsAfterAdd++;
      return { entries: inForce, next: null };
    }),
  );
  using _add = answerRpc(WS_METHODS.threadRecordAdd, (input: ThreadRecordAddInput) =>
    Effect.sync(() => {
      added.push(input);
      const entry = { ...instruction, ...input.entry, id: instruction.id };
      inForce = [entry];
      return entry;
    }),
  );
  const { stack, rail, panel } = await mount(thread);
  await using _app = stack;
  await rail.click();
  await showContextInstructions(panel);
  // The panel's actions fold into a menu when it is narrow.
  const direct = panel.getByRole("button", { name: "Add instruction", exact: true });
  if (direct.query()) await direct.click();
  else {
    await panel.getByRole("button", { name: "Instructions actions" }).click();
    await page.getByRole("menuitem", { name: "Add standing instruction" }).click();
  }
  const form = panel.getByRole("region", { name: "Add standing instruction" });
  const text = "Keep every word. ".repeat(236).slice(0, 4_000);
  await form.getByLabelText("Label", { exact: true }).fill("Long instruction");
  await form.getByLabelText("Entry text", { exact: true }).fill(text);
  await form.getByLabelText("Covers", { exact: true }).fill("Release work");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect.element(form).not.toBeInTheDocument();
  // The record keeps the wording exactly as typed, all 4,000 characters.
  expect(added[0]?.entry.text).toHaveLength(4_000);
  expect(added).toEqual([
    {
      threadId: thread.id,
      entry: {
        kind: "instruction",
        label: "Long instruction",
        text,
        appliesTo: "Release work",
      },
    },
  ]);
  await expect
    .element(panel.getByRole("listitem", { name: /Long instruction, in force/ }))
    .toBeVisible();
  await vi.waitFor(() => expect(readsAfterAdd).toBeGreaterThan(0), { timeout: 2_000 });
});

it("restores a withdrawn entry from History and offers nothing for a discarded one", async () => {
  const { thread, instruction, proposal, overview } = fixture("record-history");
  const withdrawn = {
    ...instruction,
    revision: 2,
    state: "retired",
    retiredAs: "withdrawn",
  } as const;
  const discarded = { ...proposal, revision: 2, state: "retired", retiredAs: "discarded" } as const;
  const restored: unknown[] = [];
  let currentReadsAfterRestore = 0;
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.succeed(overview({ inForce: [], proposed: [] })),
  );
  using _history = answerRpc(WS_METHODS.decisionsHistory, () =>
    Effect.succeed({ decisions: [], sources: [], next: null }),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, ({ view }: ThreadRecordReadInput) =>
    Effect.sync(() => {
      if (view === "current" && restored.length) currentReadsAfterRestore++;
      return { entries: view === "retired" ? [withdrawn, discarded] : [], next: null };
    }),
  );
  using _restore = answerRpc(WS_METHODS.threadRecordRestore, (input: unknown) =>
    Effect.sync(() => {
      restored.push(input);
      return { ...instruction, revision: 3 };
    }),
  );
  const { stack, rail, panel } = await mount(thread);
  await using _app = stack;
  await rail.click();
  await showContextInstructions(panel);
  await panel.getByRole("button", { name: /^Instructions views:/ }).click();
  await page.getByRole("menuitemradio", { name: "History" }).click();
  const history = panel.getByRole("region", { name: "Thread record history" });
  const discardedRow = history.getByRole("listitem", { name: /Exact wording, Discarded/ });
  await expect.element(discardedRow).toBeVisible();
  await expect
    .element(discardedRow.getByRole("button", { name: "Restore" }))
    .not.toBeInTheDocument();
  await history
    .getByRole("listitem", { name: /Release receipts, Withdrawn/ })
    .getByRole("button", { name: "Restore" })
    .click();
  await vi.waitFor(() =>
    expect(restored).toEqual([{ threadId: thread.id, id: instruction.id, expectedRevision: 2 }]),
  );
  await vi.waitFor(() => expect(currentReadsAfterRestore).toBeGreaterThan(0), { timeout: 2_000 });
});

it("opens Decisions on a record entry in force and focuses it there", async () => {
  const { thread, instruction, legacyDecision, overview } = fixture("record-link");
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.succeed(overview({ inForce: [legacyDecision, instruction], proposed: [] })),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null }),
  );
  const { stack, panel } = await mount(thread);
  await using _app = stack;
  await act(() =>
    openRecordEntryInPanel({ environmentId: ENVIRONMENT_ID, threadId: thread.id }, instruction.id),
  );
  const row = panel.getByRole("listitem", { name: /Release receipts, in force/ });
  await expect.element(row).toBeVisible();
  await vi.waitFor(() => expect(document.activeElement).toBe(row.element()));
});

it("points to the Thread record tab when an older server sends no record entries", async () => {
  const { thread, proposal, overview } = fixture("record-older-server");
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.succeed(overview(undefined)),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [proposal], next: null }),
  );
  const { stack, rail, panel } = await mount({ ...thread, shell: { recordDraftCount: 1 } }, 1280);
  await using _app = stack;
  await rail.click();
  await showContextInstructions(panel);
  await expect.element(panel.getByText("1 proposed thread record entry")).toBeVisible();
  await panel.getByRole("button", { name: "Review", exact: true }).click();
  await expect.element(panel.getByRole("row", { name: /Exact wording/ })).toBeVisible();
});

async function startAddingInstruction(panel: ReturnType<typeof page.getByRole>) {
  const direct = panel.getByRole("button", { name: "Add instruction", exact: true });
  if (direct.query()) await direct.click();
  else {
    await panel.getByRole("button", { name: "Instructions actions" }).click();
    await page.getByRole("menuitem", { name: "Add standing instruction" }).click();
  }
  return panel.getByRole("region", { name: "Add standing instruction" });
}

it("keeps focus on the end date and scope while the user changes them", async () => {
  const { thread, overview } = fixture("record-focus");
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.succeed(overview({ inForce: [], proposed: [] })),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null }),
  );
  const { stack, rail, panel } = await mount(thread);
  await using _app = stack;
  await rail.click();
  await showContextInstructions(panel);
  const form = await startAddingInstruction(panel);
  const label = form.getByLabelText("Label", { exact: true });
  await expect.poll(() => document.activeElement).toBe(label.element());
  await form.getByRole("combobox", { name: "Until" }).click();
  await page.getByRole("option", { name: "Through a date…" }).click();
  const lastDay = form.getByLabelText("Last day");
  await lastDay.fill("2030-06-12");
  await expect.element(form.getByText(/^Applies through/)).toBeVisible();
  expect(document.activeElement).toBe(lastDay.element());
  const scope = form.getByRole("combobox", { name: "Applies to" });
  await scope.click();
  await page.getByRole("option", { name: /^Project Checkout/ }).click();
  await expect
    .element(form.getByRole("button", { name: "Widen to Project Checkout" }))
    .toBeVisible();
  expect(document.activeElement).not.toBe(label.element());
});

it("refreshes In force and the Thread record tab at once after a write in either", async () => {
  const { thread, proposal, overview } = fixture("record-refresh");
  let entry = proposal;
  let overviews = 0;
  let reads = 0;
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.sync(() => {
      overviews++;
      return overview(
        entry.state === "proposed"
          ? { inForce: [], proposed: [entry] }
          : { inForce: [entry], proposed: [] },
      );
    }),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.sync(() => {
      reads++;
      return { entries: [entry], next: null };
    }),
  );
  using _revise = answerRpc(WS_METHODS.threadRecordRevise, (input: ThreadRecordReviseInput) =>
    Effect.sync(() => {
      entry = { ...entry, ...input.entry, revision: entry.revision + 1, state: "active" };
      return entry;
    }),
  );
  using _retire = answerRpc(WS_METHODS.threadRecordRetire, () =>
    Effect.sync(() => {
      entry = { ...entry, revision: entry.revision + 1, state: "retired", retiredAs: "withdrawn" };
      return entry;
    }),
  );
  const { stack, rail, panel } = await mount(thread);
  await using _app = stack;
  await rail.click();
  await showContextInstructions(panel);
  const card = panel.getByRole("group", { name: /Exact wording, awaiting/ });
  await expect.element(card).toBeVisible();
  const readsBefore = reads;
  await card.getByRole("button", { name: "Confirm", exact: true }).click();
  // Both views poll every 5 seconds; a write must not wait for the next poll.
  await vi.waitFor(() => expect(reads).toBeGreaterThan(readsBefore), { timeout: 2_000 });

  await panel.getByRole("button", { name: /^Instructions views:/ }).click();
  await page.getByRole("menuitemradio", { name: /^Thread record/ }).click();
  const overviewsBefore = overviews;
  await panel
    .getByRole("row", { name: /Exact wording/ })
    .getByRole("button", { name: "Retire", exact: true })
    .click();
  await vi.waitFor(() => expect(overviews).toBeGreaterThan(overviewsBefore), { timeout: 2_000 });
});

it("says once that an added instruction stayed at this thread when widening it fails", async () => {
  const { thread, instruction, overview } = fixture("record-add-widen-refused");
  let inForce: ThreadRecordEntry[] = [];
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.sync(() => overview({ inForce, proposed: [] })),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null }),
  );
  using _add = answerRpc(WS_METHODS.threadRecordAdd, (input: ThreadRecordAddInput) =>
    Effect.sync(() => {
      const entry = { ...instruction, ...input.entry };
      inForce = [entry];
      return entry;
    }),
  );
  using _rescope = answerRpc(WS_METHODS.threadRecordRescope, () =>
    Effect.fail(new ThreadRecordError({ code: "widen" })),
  );
  const { stack, rail, panel } = await mount(thread);
  await using _app = stack;
  const toasts = vi.spyOn(toastManager, "add");
  using _toasts = { [Symbol.dispose]: () => toasts.mockRestore() };
  await rail.click();
  await showContextInstructions(panel);
  const form = await startAddingInstruction(panel);
  await form.getByLabelText("Label", { exact: true }).fill("Widened");
  await form.getByLabelText("Entry text", { exact: true }).fill("Ask before deploying.");
  await form.getByLabelText("Covers", { exact: true }).fill("Deploys");
  await form.getByRole("combobox", { name: "Applies to" }).click();
  await page.getByRole("option", { name: /^Project Checkout/ }).click();
  await form.getByRole("button", { name: "Widen to Project Checkout" }).click();
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await vi.waitFor(() =>
    expect(toasts.mock.calls.map(([toast]) => [toast.type, toast.title])).toEqual([
      ["warning", "Widened added for this thread only"],
    ]),
  );
  await expect
    .element(
      panel
        .getByRole("region", { name: "This thread" })
        .getByRole("listitem", { name: /Widened, in force/ }),
    )
    .toBeVisible();
});

it("keeps a withdrawn received instruction in place with Undo, restoring it in its own thread", async () => {
  const { thread, instruction, overview } = fixture("record-received-withdraw");
  const other = "thread-elsewhere" as typeof thread.id;
  let received: ThreadRecordEntry = {
    ...instruction,
    threadId: other,
    label: "Shared rule",
    scope: project,
  };
  const retired: ThreadRecordRetireInput[] = [];
  const restored: unknown[] = [];
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.sync(() => ({
      ...overview({ inForce: received.state === "active" ? [received] : [], proposed: [] }),
      sources: [{ threadId: other, title: "Elsewhere", archived: false }],
    })),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null }),
  );
  using _retire = answerRpc(WS_METHODS.threadRecordRetire, (input: ThreadRecordRetireInput) =>
    Effect.sync(() => {
      retired.push(input);
      received = { ...received, revision: 2, state: "retired", retiredAs: "withdrawn" };
      return received;
    }),
  );
  using _restore = answerRpc(WS_METHODS.threadRecordRestore, (input: unknown) =>
    Effect.sync(() => {
      restored.push(input);
      received = { ...received, revision: 3, state: "active" };
      delete (received as { retiredAs?: string }).retiredAs;
      return received;
    }),
  );
  const { stack, rail, panel } = await mount(thread);
  await using _app = stack;
  await rail.click();
  await showContextInstructions(panel);
  const group = panel.getByRole("region", { name: "Project Checkout" });
  await group
    .getByRole("listitem", { name: /Shared rule, in force/ })
    .getByRole("button", { name: "Withdraw", exact: true })
    .click();
  expect(retired).toEqual([{ threadId: other, id: instruction.id, expectedRevision: 1 }]);
  const withdrawn = group.getByRole("listitem", { name: /Shared rule, withdrawn/ });
  await expect.element(withdrawn).toBeVisible();
  await withdrawn.getByRole("button", { name: "Undo", exact: true }).click();
  await vi.waitFor(() =>
    expect(restored).toEqual([{ threadId: other, id: instruction.id, expectedRevision: 2 }]),
  );
  await expect
    .element(group.getByRole("listitem", { name: /Shared rule, in force/ }))
    .toBeVisible();
});

it("leaves decisions and record proposals awaiting the user off the Collaboration rail", async () => {
  const { thread, overview } = fixture("record-rail-count");
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () =>
    Effect.succeed(overview({ inForce: [], proposed: [] })),
  );
  using _read = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null }),
  );
  const { stack, rail } = await mount({
    ...thread,
    shell: { recordDraftCount: 1, pendingDecisionCount: 2 },
  });
  await using _app = stack;
  const collaboration = page.getByRole("button", { name: "Collaboration", exact: true });
  await expect.element(collaboration).toBeVisible();
  await expect.element(collaboration).toHaveTextContent("");
  await expect.element(rail).toHaveTextContent("");
});
