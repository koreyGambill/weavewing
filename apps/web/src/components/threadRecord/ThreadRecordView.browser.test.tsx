import { createMemoryHistory } from "@tanstack/react-router";
import {
  WS_METHODS,
  type ThreadRecordAddInput,
  type ThreadRecordEntry,
  type ThreadRecordReadInput,
  type ThreadRecordRetireInput,
  type ThreadRecordReviseInput,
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
import { useToolSidebarStore } from "../../toolSidebarStore";
import { useSideToolPreferences } from "../SideToolFrame";
import {
  ENVIRONMENT_ID,
  answerRpc,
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
  const rail = screen.getByRole("button", { name: "Thread record", exact: true });
  await expect.element(rail).toBeVisible();
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  return { stack: stack.move(), rail, panel };
}

it("loads the deferred rail count when the record opens and stops reading when it closes", async () => {
  const { thread, draft } = recordThread("record-badge");
  let countReads = 0;
  let pendingCount = 1;
  using _entries = answerRpc(WS_METHODS.threadRecordRead, ({ view }: ThreadRecordReadInput) =>
    Effect.sync(() => {
      if (view !== "pending-count") return { entries: [draft], next: null };
      countReads++;
      return { entries: [], next: null, pendingCount };
    }),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
  const { stack, rail } = await mountRecordThread(thread);
  await using _app = stack;
  const badge = rail.getByText("1", { exact: true });
  await expect.element(badge).not.toBeInTheDocument();
  expect(countReads).toBe(0);
  await rail.click();
  await expect.element(badge).toBeVisible();

  await rail.click();
  await vi.waitFor(() => expect(document.getElementById("side-area")).toBeNull());
  const readsAfterFirstOpen = countReads;
  pendingCount = 2;
  await rail.click();
  const refreshedBadge = rail.getByText("2", { exact: true });
  await expect.element(refreshedBadge).toBeVisible();
  expect(countReads).toBeGreaterThan(readsAfterFirstOpen);

  await rail.click();
  await vi.waitFor(() => expect(document.getElementById("side-area")).toBeNull());
  const readsWhenClosed = countReads;
  using _timers = fakeTimers();
  await act(() => vi.advanceTimersByTime(15_000));
  await expect.element(refreshedBadge).toBeVisible();
  expect(countReads).toBe(readsWhenClosed);
});

it("tracks the shared UTC preference across tool changes and reopening", async () => {
  const { thread } = recordThread("record-time");
  using _entries = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null, pendingCount: 0 }),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
  const { stack, rail, panel } = await mountRecordThread(thread);
  await using _app = stack;
  const preferences = useSideToolPreferences.getState();
  stack.defer(() => preferences.setUtc(preferences.utc));
  await act(() => preferences.setUtc(false));
  await rail.click();
  const actions = panel.getByRole("button", { name: "Thread record actions", exact: true });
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
  await rail.click();
  await actions.click();
  await expect.element(utc).toHaveAttribute("aria-checked", "true");
});

it("counts the rows in Entries, including drafts, and updates the count when filtered", async () => {
  const { thread, draft } = recordThread("record-count");
  using _entries = answerRpc(WS_METHODS.threadRecordRead, ({ view }: ThreadRecordReadInput) =>
    Effect.succeed(
      view === "pending-count"
        ? { entries: [], next: null, pendingCount: 1 }
        : { entries: view === "current" ? [draft] : [], next: null },
    ),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
  const { stack, rail, panel } = await mountRecordThread(thread);
  await using _app = stack;
  await rail.click();
  await expect
    .element(panel.getByRole("button", { name: "Thread record views: Entries 1" }))
    .toBeVisible();
  await panel.getByRole("button", { name: "Filter record entries" }).click();
  await page.getByRole("menuitemradio", { name: "Expired" }).click();
  await expect.element(panel.getByText("No expired entries.")).toBeVisible();
  await expect
    .element(panel.getByRole("button", { name: "Thread record views: Entries 0" }))
    .toBeVisible();
});

it("creates an entry with local time, edits its UTC expiration, and clears it", async () => {
  const { thread, draft } = recordThread("record-editor");
  let entry: ThreadRecordEntry | undefined;
  using _entries = answerRpc(WS_METHODS.threadRecordRead, ({ view }: ThreadRecordReadInput) =>
    Effect.sync(() => ({
      entries: view === "current" && entry ? [entry] : [],
      next: null,
      pendingCount: 0,
    })),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
  using _add = answerRpc(WS_METHODS.threadRecordAdd, (input: ThreadRecordAddInput) =>
    Effect.sync(() => {
      entry = {
        ...draft,
        ...input.entry,
        threadId: input.threadId,
        author: "user",
        state: "active",
      };
      return entry;
    }),
  );
  using _revise = answerRpc(WS_METHODS.threadRecordRevise, (input: ThreadRecordReviseInput) =>
    Effect.sync(() => {
      entry = {
        ...draft,
        ...input.entry,
        revision: input.expectedRevision + 1,
        author: "user",
        state: "active",
      };
      return entry;
    }),
  );

  const { stack, rail, panel } = await mountRecordThread(thread);
  await using _app = stack;
  const preferences = useSideToolPreferences.getState();
  stack.defer(() => preferences.setUtc(preferences.utc));
  await act(() => preferences.setUtc(false));

  await rail.click();
  await panel.getByRole("button", { name: "Thread record actions" }).click();
  await page.getByRole("menuitem", { name: "Add", exact: true }).click();
  await panel.getByLabelText("Label", { exact: true }).fill("Review before release");
  await panel.getByLabelText("Entry text", { exact: true }).fill("Check the receipts.");
  await panel.getByLabelText("Applies to", { exact: true }).fill("Release work");
  const localUntil = "2030-06-12T12:34";
  await panel.getByLabelText("Until (local time)", { exact: true }).fill(localUntil);
  const save = panel.getByRole("button", { name: "Save", exact: true });
  await save.click();
  const row = panel.getByRole("row", { name: /Review before release/ });
  await expect.element(row).toBeVisible();
  expect(entry).toMatchObject({
    threadId: thread.id,
    kind: "instruction",
    label: "Review before release",
    text: "Check the receipts.",
    appliesTo: "Release work",
    until: new Date(localUntil).toISOString(),
  });

  await act(() => preferences.setUtc(true));
  await row.getByRole("button", { name: "Edit", exact: true }).click();
  const until = panel.getByLabelText("Until (UTC)", { exact: true });
  await until.fill("2030-06-13T15:09");
  await save.click();
  await expect.element(save).not.toBeInTheDocument();
  expect(entry?.until).toBe("2030-06-13T15:09:00.000Z");

  await row.getByRole("button", { name: "Edit", exact: true }).click();
  await until.fill("");
  await save.click();
  await expect.element(row.getByRole("definition").filter({ hasText: /^Standing$/ })).toBeVisible();
  expect(entry).not.toHaveProperty("until");
});

it("retires a confirmed entry and rejects a proposed entry into Retired", async () => {
  const { thread, draft } = recordThread("record-retire");
  const active: ThreadRecordEntry = {
    ...draft,
    id: "c8b28deb-1afe-4e9b-8847-64b159a96ae3",
    position: 2,
    label: "Release receipts",
    author: "user",
    state: "active",
    revision: 3,
  };
  let entries = [draft, active];
  const writes: ThreadRecordRetireInput[] = [];
  using _entries = answerRpc(WS_METHODS.threadRecordRead, ({ view }: ThreadRecordReadInput) =>
    Effect.sync(() => ({
      entries:
        view === "pending-count"
          ? []
          : entries.filter((entry) =>
              view === "retired" ? entry.state === "retired" : entry.state !== "retired",
            ),
      next: null,
      pendingCount: entries.filter((entry) => entry.state === "proposed").length,
    })),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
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

  const { stack, rail, panel } = await mountRecordThread(thread);
  await using _app = stack;
  await rail.click();
  const activeRow = panel.getByRole("row", { name: /Release receipts/ });
  const draftRow = panel.getByRole("row", { name: /Release reports/ });
  await activeRow.getByRole("button", { name: "Retire", exact: true }).click();
  await expect.element(activeRow).not.toBeInTheDocument();
  await draftRow.getByRole("button", { name: "Reject", exact: true }).click();
  await expect.element(draftRow).not.toBeInTheDocument();
  await expect.element(rail.getByText("1", { exact: true })).not.toBeInTheDocument();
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

it("keeps the copy action at the right edge of a wide preview strip", async () => {
  const { thread } = recordThread("record-preview-alignment");
  using _entries = answerRpc(WS_METHODS.threadRecordRead, () =>
    Effect.succeed({ entries: [], next: null, pendingCount: 0 }),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
  const { stack, rail, panel } = await mountRecordThread(thread);
  await using _app = stack;
  await rail.click();
  await panel.getByRole("button", { name: "Maximize side panel" }).click();
  await panel.getByRole("tab", { name: /^Preview/ }).click();
  const strip = panel.getByRole("group", { name: "Thread record controls" });
  const copy = strip.getByRole("button", { name: "Copy delivered record" });
  await expect.element(copy).toBeVisible();
  await vi.waitFor(() => {
    const stripEdge = strip.element().getBoundingClientRect().right;
    const copyEdge = copy.element().getBoundingClientRect().right;
    expect(stripEdge - copyEdge).toBeLessThan(20);
  });
});

it("fits the entry controls, confirmed token meter, and table in a 300 px panel", async () => {
  const { thread, draft } = recordThread("record-compact");
  const entry = {
    ...draft,
    text: "Keep wording exact, including " + "a-long-unbroken-word-".repeat(8),
    appliesTo: "Release documentation, announcements, and follow-up notes",
    until: "2030-06-13T15:09:00.000Z",
    state: "active" as const,
  };
  using _entries = answerRpc(WS_METHODS.threadRecordRead, ({ view }: ThreadRecordReadInput) =>
    Effect.succeed(
      view === "pending-count"
        ? { entries: [], next: null, pendingCount: 0 }
        : { entries: [entry], next: null, entryEstimates: { [entry.id]: 354 } },
    ),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () =>
    Effect.succeed({ ...emptyPreview, budget: { maxTokens: 2_000, estimatedTokens: 354 } }),
  );
  const { stack, rail, panel } = await mountRecordThread(thread);
  await using _app = stack;
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 300 }));
  await rail.click();

  const strip = panel.getByRole("group", { name: "Thread record controls" });
  const controls = [
    strip.getByRole("button", { name: "Thread record views: Entries 1" }),
    strip.getByRole("button", { name: "Search record entries" }),
    strip.getByRole("button", { name: "Filter record entries" }),
    strip.getByRole("button", { name: "Thread record actions" }),
  ];
  const meter = panel.getByRole("meter", {
    name: "Thread record token budget for confirmed entries",
  });
  const table = panel.getByRole("table", { name: "Record entries" });
  await expect.element(meter).toBeVisible();
  const budget = meter.element().parentElement!;
  await userEvent.keyboard("{Shift}");
  await act(() => budget.focus());
  expect(document.activeElement).toBe(budget);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(
      "Estimated tokens for confirmed entries",
    ),
  );
  expect(budget.textContent).toContain("354 / 2,000 tokens");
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
