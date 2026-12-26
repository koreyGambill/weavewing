import type { EnvironmentId, ThreadId } from "@weave/contracts";
import { resolveThreadGlyph } from "@weave/client-runtime/thread-glyphs";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../../test/render";
import { useToolSidebarStore } from "../../../toolSidebarStore";
import { useWaitingToolStore } from "../../questions/waitingToolState";
import { openInbox } from "../../inbox/openInbox";
import { SidebarProvider } from "../../ui/sidebar";
import { openWaitingList } from "./waitingListCommand";
import type { WaitingThread } from "./waitingThreads.logic";
import { useWaitingOnYou } from "./waitingOnYou";
import { WaitingOnYouRow, WaitingThreadsList } from "./WaitingOnYouRow";

const entry = (id: string, title: string): WaitingThread => ({
  key: `env-1:${id}`,
  ref: { environmentId: "env-1" as EnvironmentId, threadId: id as ThreadId },
  title,
  request: null,
  counts: [{ kind: "task", count: 1 }],
  items: [],
  discussing: 0,
  updatedAtMs: 0,
  snoozedUntil: null,
});

vi.mock(import("./waitingOnYou"), () => ({
  useWaitingMachines: () => new Map(),
  useWaitingOnYou: vi.fn(() => ({
    threads: {
      waiting: [
        {
          ...entry("t1", "Retry toast"),
          counts: [{ kind: "question", count: 2 }],
          items: [
            { kind: "question", ref: "Q12", key: "q12", title: "Keep the retry cap?", rows: 1 },
          ],
        } satisfies WaitingThread,
        entry("t2", "Webhook backoff"),
      ],
      onAgent: [{ ...entry("t3", "Release notes"), counts: [], discussing: 1 }],
    },
    snoozed: { waiting: [], onAgent: [] },
    visible: true,
    enabledCount: 1,
  })),
}));

vi.mock(import("../../../state/entities"), async (original) => {
  const actual = await original();
  const useQuietThreadShell: typeof actual.useQuietThreadShell = (ref) =>
    ref?.threadId === "t1"
      ? ({ id: "t1" as ThreadId, glyphSeed: 7 } as never)
      : actual.useQuietThreadShell(ref);
  return { ...actual, useQuietThreadShell };
});

it("loads without the cards and chat markdown, so the always-mounted row stays light", () => {
  // ChatMarkdown's file icons add this sprite when their module loads.
  expect(document.getElementById("weave-pierre-file-icon-sprite")).toBeNull();
});

it("opens from the keyboard, moves with arrows, and hands focus back to the row on Escape", async () => {
  await page.viewport(390, 844);
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <WaitingOnYouRow />
    </SidebarProvider>,
  );
  const row = screen.getByRole("button", { name: "Waiting: 2 threads waiting on you" });
  await expect.element(row).toBeVisible();
  // The row wears the Waiting tool's hourglass, not the old person icon.
  expect(row.element().querySelector("svg.lucide-hourglass")).not.toBeNull();

  row.element().focus();
  await userEvent.keyboard("{Enter}");
  const first = page.getByRole("button", { name: "Retry toast: 2 questions" });
  await vi.waitFor(() => expect(document.activeElement).toBe(first.element()));
  await expect
    .element(page.getByRole("button", { name: "Release notes: 1 discussing" }))
    .toBeVisible();

  // Each waiting item is its own stop, under its thread.
  await userEvent.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(
    page.getByRole("button", { name: "Q12 Keep the retry cap?" }).element(),
  );
  await userEvent.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(
    page.getByRole("button", { name: "Webhook backoff: 1 task" }).element(),
  );
  await userEvent.keyboard("{End}");
  expect(document.activeElement).toBe(
    page.getByRole("button", { name: "Release notes: 1 discussing" }).element(),
  );
  await userEvent.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(first.element());

  await userEvent.keyboard("{Escape}");
  await expect.element(first).not.toBeInTheDocument();
  await vi.waitFor(() => expect(document.activeElement).toBe(row.element()));
});

it("says what a stopped thread asks, though it holds no cards", async () => {
  const stopped: WaitingThread = {
    ...entry("t9", "Release build"),
    counts: [],
    request: { kind: "approval", text: "Approve: npm publish", more: 0 },
  };
  await using _screen = await render(
    <SidebarProvider defaultOpen>
      <WaitingThreadsList threads={{ waiting: [stopped], onAgent: [] }} />
    </SidebarProvider>,
  );
  await expect
    .element(page.getByRole("button", { name: "Release build: Approve: npm publish" }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Approve: npm publish", exact: true }))
    .toBeVisible();
});

it("shows only waiting threads in the narrow sheet", async () => {
  await page.viewport(390, 844);
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <WaitingOnYouRow />
    </SidebarProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: /^Waiting:/ }));
  const sheet = page.getByRole("dialog", { name: "Waiting" });
  await expect.element(sheet.getByText("Retry toast")).toBeVisible();
  expect(sheet.query()?.textContent).not.toMatch(/Inbox|Alerts/);
  // Rows lead with the thread's symbol, as the wide Waiting tool's rows do.
  const glyph = resolveThreadGlyph("t1" as ThreadId, 7);
  expect(
    sheet
      .getByRole("button", { name: "Retry toast: 2 questions" })
      .element()
      .querySelector(`svg[aria-label="${glyph.colorName} ${glyph.name}"]`),
  ).not.toBeNull();
});

it("keeps an unnumbered row while every waiting thread is snoozed, so they stay reachable", async () => {
  await page.viewport(390, 844);
  const dozing = { ...entry("t5", "Dozing audit"), snoozedUntil: "2999-01-01T00:00:00.000Z" };
  const usual = vi.mocked(useWaitingOnYou).getMockImplementation()!;
  vi.mocked(useWaitingOnYou).mockReturnValue({
    threads: { waiting: [], onAgent: [] },
    snoozed: { waiting: [dozing], onAgent: [] },
    visible: true,
    enabledCount: 1,
  });
  try {
    await using screen = await render(
      <SidebarProvider defaultOpen>
        <WaitingOnYouRow />
      </SidebarProvider>,
    );
    const row = screen.getByRole("button", { name: "Waiting", exact: true });
    await expect.element(row).toBeVisible();
    expect(row.element().textContent).toBe("Waiting");
    await userEvent.click(row);
    await expect
      .element(page.getByRole("button", { name: "Show snoozed threads (1)" }))
      .toBeVisible();
  } finally {
    vi.mocked(useWaitingOnYou).mockImplementation(usual);
  }
});

it("replaces the wide thread-list row with the Waiting tool", async () => {
  await page.viewport(1280, 800);
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <WaitingOnYouRow />
    </SidebarProvider>,
  );
  expect(screen.container.querySelector("[data-waiting-on-you-row]")).toBeNull();
  expect(openWaitingList()).toBe(true);
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "questions" });
});

it("lists waiting threads, then those waiting on the agent, in Waiting", async () => {
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <WaitingThreadsList threads={useWaitingOnYou().threads} />
    </SidebarProvider>,
  );
  const waiting = screen.getByRole("region", { name: "Threads · 2" });
  const first = waiting.getByRole("button", { name: "Retry toast: 2 questions" });
  await expect.element(first).toBeVisible();
  await expect.element(waiting.getByText("Keep the retry cap?")).toBeVisible();
  await expect.element(waiting.getByText("Q12")).toBeVisible();
  await expect.element(waiting.getByText("+1 more")).toBeVisible();
  await expect
    .element(
      screen
        .getByRole("region", { name: "Waiting on the agent" })
        .getByRole("button", { name: "Release notes: 1 discussing" }),
    )
    .toBeVisible();
  first.element().focus();
  await userEvent.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(
    waiting.getByRole("button", { name: /Keep the retry cap\?/ }).element(),
  );
});

it("keeps snoozed threads out of Waiting until asked, and offers them when nothing else waits", async () => {
  const dozing = { ...entry("t5", "Dozing audit"), snoozedUntil: "2999-01-01T00:00:00.000Z" };
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <WaitingThreadsList
        threads={{ waiting: [], onAgent: [] }}
        snoozed={{ waiting: [dozing], onAgent: [] }}
      />
    </SidebarProvider>,
  );
  await expect.element(screen.getByText("Nothing awake is waiting on you.")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Dozing audit");

  await userEvent.click(screen.getByRole("button", { name: "Show snoozed threads (1)" }));
  const shown = screen.getByRole("region", { name: "Snoozed" });
  await expect.element(shown.getByRole("button", { name: "Dozing audit: 1 task" })).toBeVisible();
  // Shown snoozed threads still count nowhere: no numbered section names them.
  expect(screen.container.querySelector('[aria-label^="Threads"]')).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: "Hide snoozed threads" }));
  await expect.element(page.getByText("Dozing audit")).not.toBeInTheDocument();
});

it("opens a thread with an answer to read on Collaboration's Answers tab", async () => {
  useToolSidebarStore.getState().dispatch({ type: "close" });
  const answered = { ...entry("t4", "Globe site audit"), counts: [], answersToRead: 1 };
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <WaitingThreadsList threads={{ waiting: [answered], onAgent: [] }} />
    </SidebarProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: /^Globe site audit/ }));
  expect(useToolSidebarStore.getState()).toMatchObject({
    open: true,
    view: "questions",
  });
  expect(useWaitingToolStore.getState().tab).toBe("answers");
});

it("opens the side panel's Inbox at every width", async () => {
  for (const [width, height] of [
    [1280, 800],
    [390, 844],
  ] as const) {
    await page.viewport(width, height);
    useToolSidebarStore.getState().dispatch({ type: "close" });
    openInbox();
    expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "inbox" });
  }
});
