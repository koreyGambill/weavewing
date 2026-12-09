import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS, type ThreadRecordEntry, type ThreadRecordReadInput } from "@weave/contracts";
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
  using _entries = answerRpc(WS_METHODS.threadRecordRead, ({ view }: ThreadRecordReadInput) =>
    Effect.sync(() => {
      if (view !== "pending-count") return { entries: [draft], next: null };
      countReads++;
      return { entries: [], next: null, pendingCount: 1 };
    }),
  );
  using _preview = answerRpc(WS_METHODS.threadRecordPreview, () => Effect.succeed(emptyPreview));
  const { stack, rail, panel } = await mountRecordThread(thread);
  await using _app = stack;
  const badge = rail.getByText("1", { exact: true });
  await expect.element(badge).not.toBeInTheDocument();
  expect(countReads).toBe(0);
  await rail.click();
  await expect.element(badge).toBeVisible();
  expect(countReads).toBe(1);
  await rail.click();
  await expect.element(panel).not.toBeInTheDocument();
  using _timers = fakeTimers();
  await act(() => vi.advanceTimersByTime(15_000));
  await expect.element(badge).toBeVisible();
  expect(countReads).toBe(1);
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
  await panel.getByRole("combobox", { name: "Filter record entries" }).click();
  await page.getByRole("option", { name: "Expired" }).click();
  await expect.element(panel.getByText("No expired entries.")).toBeVisible();
  await expect
    .element(panel.getByRole("button", { name: "Thread record views: Entries 0" }))
    .toBeVisible();
});
