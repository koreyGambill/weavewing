import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  WS_METHODS,
  type ThreadRecordEntry,
  type ThreadRecordReadInput,
  type ThreadRecordRetireInput,
  type ThreadRecordReviseInput,
  type ThreadId,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { AppRoot } from "../../AppRoot";
import "../../index.css";
import "../ChatView";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { getRouter } from "../../router";
import { usePanelThreadScopes } from "../../panelThreadScope";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { useWaitingToolStore } from "../questions/waitingToolState";
import { openRecordEntryInPanel, openThreadInstructions } from "../decisions/decisionReveal";
import { useSideToolPreferences } from "../SideToolFrame";
import {
  ENVIRONMENT_ID,
  answerRpc,
  emitThreadShell,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { showContextOverrides } from "../../../test/contextOverrides";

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

const emptyPreview = {
  text: "",
  header: "",
  headerTokens: 0,
  estimatedTokens: 0,
  budget: { maxTokens: 2_000, estimatedTokens: 0 },
  entries: [],
};

function recordThread(name: string) {
  const thread = threadWithHistory(name, 1);
  const draft: ThreadRecordEntry = {
    threadId: thread.id,
    id: "a2b6f87b-f23d-4a59-a08e-ea84c688230d",
    position: 1,
    revision: 1,
    kind: "instruction",
    author: "agent",
    state: "proposed",
    writtenAt: "2026-01-01T00:00:00.000Z",
    label: "Release reports",
    text: "Keep the wording.",
    appliesTo: "This release",
  };
  return { thread, draft };
}

async function mountRecordThread(thread: ReturnType<typeof threadWithHistory>) {
  await using stack = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(1280, 800);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  useWaitingToolStore.setState(useWaitingToolStore.getInitialState());
  usePanelThreadScopes.setState(usePanelThreadScopes.getInitialState());
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  stack.use(installFakeEnvironment([thread]));
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot supplies its router.
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));
  const rail = screen.getByRole("button", { name: "Context", exact: true });
  await expect.element(rail).toBeVisible();
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  return { stack: stack.move(), rail, panel };
}

const emptyOverview = {
  inForce: [],
  awaiting: [],
  scopes: [{ scope: { kind: "thread" }, threadCount: 1 }],
  sources: [],
  newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: [] },
};

async function openRecordTab(threadId: ThreadId, panel: ReturnType<typeof page.getByRole>) {
  await act(() => openThreadInstructions(scopeThreadRef(ENVIRONMENT_ID, threadId)));
  const picker = panel.getByRole("button", { name: /^Overrides views:/ });
  const tab = panel.getByRole("tab", { name: /^Thread record/ });
  await vi.waitFor(() => expect(picker.query() ?? tab.query()).not.toBeNull());
  if (tab.query()?.checkVisibility()) {
    await tab.click();
  } else {
    await picker.click();
    await page.getByRole("menuitemradio", { name: /^Thread record/ }).click();
  }
}

it("keeps the thread's pushed record draft count off the Collaboration rail without reading the record", async () => {
  const { thread } = recordThread("record-badge");
  let reads = 0;
  using _entries = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.sync(() => {
      reads++;
      return { entries: [], next: null };
    }),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
  const { stack } = await mountRecordThread({ ...thread, shell: { recordDraftCount: 1 } });
  await using _app = stack;
  const collaboration = page
    .getByRole("toolbar", { name: "Side panel views" })
    .getByRole("button", { name: "Collaboration", exact: true });
  await expect.element(collaboration).toBeVisible();
  await expect.element(page.getByText(thread.title).first()).toBeVisible();
  await vi.waitFor(() => emitThreadShell({ ...thread, shell: { recordDraftCount: 2 } }));
  await expect.element(collaboration).toHaveTextContent("");
  expect(reads).toBe(0);
});

it("tracks the shared UTC preference across tool changes and reopening", async () => {
  const { thread } = recordThread("record-time");
  using _entries = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null }),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () => Effect.succeed(emptyOverview));
  const { stack, rail, panel } = await mountRecordThread(thread);
  await using _app = stack;
  const preferences = useSideToolPreferences.getState();
  stack.defer(() => preferences.setUtc(preferences.utc));
  await act(() => preferences.setUtc(false));
  await openRecordTab(thread.id, panel);
  const actions = panel.getByRole("button", { name: "Overrides actions", exact: true });
  const utc = page.getByRole("menuitemcheckbox", { name: "Show times in UTC" });
  await actions.click();
  await expect.element(utc).toHaveAttribute("aria-checked", "false");
  await act(() => preferences.setUtc(true));
  await expect.element(utc).toHaveAttribute("aria-checked", "true");
  await utc.click();
  expect(useSideToolPreferences.getState().utc).toBe(false);
  await rail.click();
  await expect.element(panel).not.toBeInTheDocument();
  await act(() => preferences.setUtc(true));
  await openRecordTab(thread.id, panel);
  await actions.click();
  await expect.element(utc).toHaveAttribute("aria-checked", "true");
});

it("counts the record's rows, including drafts, and updates the count when filtered", async () => {
  const { thread, draft } = recordThread("record-count");
  using _entries = answerRpc(WS_METHODS.threadRecordRead, ({ view }: ThreadRecordReadInput) =>
    Effect.succeed({ entries: view === "current" ? [draft] : [], next: null }),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () => Effect.succeed(emptyOverview));
  const { stack, panel } = await mountRecordThread(thread);
  await using _app = stack;
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 360 }));
  await openRecordTab(thread.id, panel);
  await expect
    .element(panel.getByRole("button", { name: "Overrides views: Thread record 1" }))
    .toBeVisible();
  await expect
    .element(panel.getByRole("cell", { name: "Standing instructions", exact: true }))
    .toBeVisible();
  await panel.getByRole("button", { name: "Filter record entries" }).click();
  await page.getByRole("menuitemradio", { name: "Expired" }).click();
  await expect.element(panel.getByText("No expired entries.")).toBeVisible();
  await expect
    .element(panel.getByRole("button", { name: "Overrides views: Thread record 0" }))
    .toBeVisible();
});

it("keeps an override's exact end date or changes it to another date", async () => {
  const { thread, draft } = recordThread("record-editor");
  const exact = "2030-06-13T15:09:00.000Z";
  let entry: ThreadRecordEntry = {
    ...draft,
    author: "user",
    state: "active",
    until: exact,
    source: { kind: "question", questionId: "Q-3" },
  };
  const writes: ThreadRecordReviseInput[] = [];
  using _entries = answerRpc(WS_METHODS.threadRecordRead, ({ view }: ThreadRecordReadInput) =>
    Effect.sync(() => ({ entries: view === "current" ? [entry] : [], next: null })),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () => Effect.succeed(emptyOverview));
  using _revise = answerRpc(WS_METHODS.threadRecordRevise, (input: ThreadRecordReviseInput) =>
    Effect.sync(() => {
      writes.push(input);
      const { until: _until, ...rest } = entry;
      entry = { ...rest, ...input.entry, revision: input.expectedRevision + 1 };
      return entry;
    }),
  );

  const { stack, panel } = await mountRecordThread(thread);
  await using _app = stack;
  await openRecordTab(thread.id, panel);
  const row = panel.getByRole("row", { name: /Release reports/ });
  const save = panel.getByRole("button", { name: "Save", exact: true });
  const until = panel.getByRole("combobox", { name: "Until" });

  await row.getByRole("button", { name: "Edit", exact: true }).click();
  await expect.element(until).toHaveTextContent("Keep its end date");
  await save.click();
  await expect.element(save).not.toBeInTheDocument();
  expect(writes[0]).toMatchObject({
    id: draft.id,
    expectedRevision: 1,
    entry: {
      kind: "instruction",
      text: draft.text,
      until: exact,
      source: { kind: "question", questionId: "Q-3" },
    },
  });

  await row.getByRole("button", { name: "Edit", exact: true }).click();
  await until.click();
  await page.getByRole("option", { name: "Through a date…" }).click();
  await panel.getByLabelText("Last day").fill("2030-07-04");
  await save.click();
  await expect.element(save).not.toBeInTheDocument();
  expect(writes[1]?.entry.until).toBe(new Date(2030, 6, 5).toISOString());

  await row.getByRole("button", { name: "Edit", exact: true }).click();
  await until.click();
  await expect.element(page.getByRole("option", { name: "Keep its end date" })).toBeVisible();
  await expect.element(page.getByRole("option", { name: "No end date" })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(writes).toHaveLength(2);
});

it("leaves a proposed entry awaiting until the user confirms it, then sends its exact wording", async () => {
  const { thread, draft } = recordThread("record-confirm");
  const long = { ...draft, text: "Keep every word. ".repeat(230).trim() };
  expect(long.text.length).toBeGreaterThan(3_900);
  let entry: ThreadRecordEntry = long;
  const writes: ThreadRecordReviseInput[] = [];
  using _entries = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.sync(() => ({ entries: [entry], next: null })),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () => Effect.succeed(emptyOverview));
  using _revise = answerRpc(WS_METHODS.threadRecordRevise, (input: ThreadRecordReviseInput) =>
    Effect.sync(() => {
      writes.push(input);
      entry = { ...entry, ...input.entry, revision: 2, author: "user", state: "active" };
      return entry;
    }),
  );
  const { stack, panel } = await mountRecordThread(thread);
  await using _app = stack;
  await openRecordTab(thread.id, panel);
  const row = panel.getByRole("row", { name: /Release reports/ });
  await expect.element(row.getByText("Awaiting you")).toBeVisible();
  // The whole wording shows, not a truncated preview.
  expect(row.element().textContent).toContain(long.text);
  expect(writes).toEqual([]);
  await row.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.element(row.getByText("Awaiting you")).not.toBeInTheDocument();
  expect(writes).toHaveLength(1);
  expect(writes[0]?.entry.text).toBe(long.text);
});

it("retires a confirmed entry and rejects a proposed entry into Retired", async () => {
  const { thread, draft } = recordThread("record-retire");
  const active: ThreadRecordEntry = {
    ...draft,
    id: "c8b28deb-1afe-4e9b-8847-64b159a96ae3",
    position: 2,
    kind: "decision",
    label: "Release receipts",
    author: "user",
    state: "active",
    revision: 3,
  };
  let entries = [draft, active];
  const writes: ThreadRecordRetireInput[] = [];
  using _entries = answerRpc(WS_METHODS.threadRecordRead, ({ view }: ThreadRecordReadInput) =>
    Effect.sync(() => ({
      entries: entries.filter((entry) =>
        view === "retired" ? entry.state === "retired" : entry.state !== "retired",
      ),
      next: null,
    })),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () => Effect.succeed(emptyOverview));
  using _retire = answerRpc(WS_METHODS.threadRecordRetire, (input: ThreadRecordRetireInput) =>
    Effect.sync(() => {
      writes.push(input);
      entries = entries.map((entry) =>
        entry.id === input.id
          ? { ...entry, revision: entry.revision + 1, state: "retired" }
          : entry,
      );
      return entries.find((entry) => entry.id === input.id)!;
    }),
  );

  const { stack, panel } = await mountRecordThread(thread);
  await using _app = stack;
  await openRecordTab(thread.id, panel);
  const activeRow = panel.getByRole("row", { name: /Release receipts/ });
  const draftRow = panel.getByRole("row", { name: /Release reports/ });
  // Each legacy kind keeps its own heading.
  await expect.element(panel.getByRole("cell", { name: "Decisions", exact: true })).toBeVisible();
  await activeRow.getByRole("button", { name: "Retire", exact: true }).click();
  await expect.element(activeRow).not.toBeInTheDocument();
  await draftRow.getByRole("button", { name: "Reject", exact: true }).click();
  await expect.element(draftRow).not.toBeInTheDocument();
  expect(writes).toEqual(
    [active, draft].map(({ id, revision }) => ({
      threadId: thread.id,
      id,
      expectedRevision: revision,
    })),
  );
  await panel.getByRole("button", { name: "Filter record entries" }).click();
  await page.getByRole("menuitemradio", { name: "Retired" }).click();
  await expect.element(activeRow).toBeVisible();
  await expect.element(draftRow).toBeVisible();
});

it("opens Decisions on one record entry from a link and focuses its row", async () => {
  const { thread, draft } = recordThread("record-link");
  const other: ThreadRecordEntry = {
    ...draft,
    id: "5b8f0d55-8d0f-4a7e-9b5e-2a3c6f0d1e44",
    position: 2,
    label: "Other entry",
    state: "active",
  };
  using _entries = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [other, draft], next: null }),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () => Effect.succeed(emptyOverview));
  const { stack, panel } = await mountRecordThread(thread);
  await using _app = stack;
  await act(() =>
    openRecordEntryInPanel({ environmentId: ENVIRONMENT_ID, threadId: thread.id }, draft.id),
  );
  const row = panel.getByRole("row", { name: /Release reports/ });
  await expect.element(row).toBeVisible();
  await vi.waitFor(() => expect(document.activeElement).toBe(row.element()));
});

it("keeps the copy action at the right edge of a wide record strip", async () => {
  const { thread } = recordThread("record-preview-alignment");
  using _entries = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null }),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () =>
    Effect.succeed({ ...emptyPreview, text: "Weavewing thread record" }),
  );
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () => Effect.succeed(emptyOverview));
  const { stack, rail, panel } = await mountRecordThread(thread);
  await using _app = stack;
  await rail.click();
  await panel.getByRole("button", { name: "Maximize side panel" }).click();
  await showContextOverrides(panel);
  await panel.getByRole("tab", { name: /^Thread record/ }).click();
  const strip = panel.getByRole("group", { name: "Overrides controls" });
  const copy = strip.getByRole("button", { name: "Copy delivered record" });
  await expect.element(copy).toBeVisible();
  await vi.waitFor(() => {
    const stripEdge = strip.element().getBoundingClientRect().right;
    const copyEdge = copy.element().getBoundingClientRect().right;
    expect(stripEdge - copyEdge).toBeLessThan(20);
  });
});

it("fits the record controls, token estimate, and table in a 300 px panel", async () => {
  const { thread, draft } = recordThread("record-compact");
  const entry = {
    ...draft,
    text: "Keep wording exact, including " + "a-long-unbroken-word-".repeat(8),
    appliesTo: "Release documentation, announcements, and follow-up notes",
    until: "2030-06-13T15:09:00.000Z",
    state: "active" as const,
  };
  using _entries = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [entry], next: null, entryEstimates: { [entry.id]: 354 } }),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () =>
    Effect.succeed({ ...emptyPreview, budget: { maxTokens: 2_000, estimatedTokens: 354 } }),
  );
  using _overview = answerRpc(WS_METHODS.decisionsOverview, () => Effect.succeed(emptyOverview));
  const { stack, panel } = await mountRecordThread(thread);
  await using _app = stack;
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 300 }));
  await openRecordTab(thread.id, panel);

  const strip = panel.getByRole("group", { name: "Overrides controls" });
  const controls = [
    strip.getByRole("button", { name: "Overrides views: Thread record 1" }),
    strip.getByRole("button", { name: "Search record entries" }),
    strip.getByRole("button", { name: "Filter record entries" }),
    strip.getByRole("button", { name: "Overrides actions" }),
  ];
  const meter = panel.getByText("About 354 tokens", { exact: true });
  const table = panel.getByRole("table", { name: "Record entries" });
  await expect.element(meter).toBeVisible();
  const budget = meter.element() as HTMLElement;
  await userEvent.keyboard("{Shift}");
  await act(() => budget.focus());
  expect(document.activeElement).toBe(budget);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(
      "Estimated tokens the agent receives for confirmed entries",
    ),
  );
  // Confirmed entries reach the agent whole, so the estimate names no cap.
  expect(budget.textContent).not.toContain("2,000");
  await expect.element(table).toBeVisible();
  await vi.waitFor(() => {
    const panelBounds = panel.element().getBoundingClientRect();
    expect(panelBounds.width).toBeCloseTo(300);
    const bounds = controls.map((control) => control.element().getBoundingClientRect());
    expect(bounds[0]!.left).toBeGreaterThanOrEqual(panelBounds.left);
    for (const [index, bound] of bounds.slice(1).entries()) {
      expect(bound.left).toBeGreaterThanOrEqual(bounds[index]!.right);
    }
    expect(bounds.at(-1)!.right).toBeLessThanOrEqual(panelBounds.right);
    expect(budget.getBoundingClientRect().right).toBeLessThanOrEqual(panelBounds.right);
    expect(table.element().getBoundingClientRect().right).toBeLessThanOrEqual(panelBounds.right);
  });
  await expect
    .element(table.getByRole("definition").filter({ hasText: entry.appliesTo }))
    .toBeVisible();
  await expect
    .element(
      table.getByRole("row", { name: /Release reports/ }).getByText("Until", { exact: true }),
    )
    .toBeVisible();
  await expect.element(table.getByRole("button", { name: `Copy ${entry.label}` })).toBeVisible();
  await controls[1]!.click();
  await expect
    .element(panel.getByRole("searchbox", { name: "Search record entries" }))
    .toBeVisible();
  await expect.element(meter).toBeVisible();
});
