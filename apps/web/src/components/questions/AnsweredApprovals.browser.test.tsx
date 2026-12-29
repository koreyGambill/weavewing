import {
  type AnsweredApproval,
  type ApprovalHistoryInput,
  RuntimeRequestId,
  type ScopedThreadRef,
  TurnItemId,
  WS_METHODS,
} from "@weave/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  answerRpc,
  assistantItem,
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { act } from "../../../test/render";
import { mountApp } from "../ToolSidebar.testkit";
import { openThreadQuestions } from "./openThreadQuestions";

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

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const APPROVAL = RuntimeRequestId.make("answered-request");
const ITEM = TurnItemId.make("answered-item");

/** A long thread whose second turn asked to remove a folder, folded since. */
function threadWithApproval(name: string): FakeThread {
  const thread = threadWithHistory(name, 14);
  const run = thread.runs[1]!;
  return {
    ...thread,
    items: thread.items.flatMap((item) =>
      item.id === thread.items[3]!.id
        ? [
            {
              ...assistantItem(thread.id, run.id, ITEM, item.ordinal - 0.5, ""),
              type: "approval_request",
              requestId: APPROVAL,
              requestKind: "command",
              prompt: "rm -rf build && echo the-rest-of-the-command",
            } as never,
            // A second call makes a group of the two, which starts closed.
            {
              ...assistantItem(thread.id, run.id, "after-approval", item.ordinal - 0.25, ""),
              type: "command_execution",
              input: "ls build",
              output: "",
              exitCode: 0,
            } as never,
            // Words between two rounds of calls give each round a fold of its own.
            assistantItem(
              thread.id,
              run.id,
              "between",
              item.ordinal - 0.2,
              "I looked at the folder.",
            ),
            {
              ...assistantItem(thread.id, run.id, "last-call", item.ordinal - 0.1, ""),
              type: "command_execution",
              input: "ls dist",
              output: "",
              exitCode: 0,
            } as never,
            item,
          ]
        : [item],
    ),
  };
}

const row = (thread: FakeThread, more: Partial<AnsweredApproval>): AnsweredApproval => ({
  requestId: RuntimeRequestId.make(`row-${more.action}`),
  threadId: thread.id,
  threadTitle: thread.title,
  runId: null,
  itemId: null,
  kind: "command",
  outcome: "approved",
  askedAt: "2026-11-02T13:59:00.000Z",
  endedAt: "2026-11-02T14:02:00.000Z",
  ...more,
});

let mounted = 0;

async function mountApprovals(
  rows: (thread: FakeThread) => ReadonlyArray<AnsweredApproval>,
  older: (thread: FakeThread) => ReadonlyArray<AnsweredApproval> = () => [],
) {
  await using fixtures = new AsyncDisposableStack();
  const thread = threadWithApproval(`approvals-${(mounted += 1)}`);
  const asked: Array<ApprovalHistoryInput> = [];
  fixtures.use(
    answerRpc(WS_METHODS.approvalHistory, (input: ApprovalHistoryInput) =>
      Effect.sync(() => {
        asked.push(input);
        return input.cursor === undefined
          ? { approvals: rows(thread), nextCursor: older(thread).length > 0 ? "older" : null }
          : { approvals: older(thread), nextCursor: null };
      }),
    ),
  );
  const { stack, screen } = await mountApp([thread], 1280);
  fixtures.use(stack);
  const ref: ScopedThreadRef = { environmentId: ENVIRONMENT_ID, threadId: thread.id };
  await act(() => openThreadQuestions(ref));
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await panel.getByRole("button", { name: "Show threads: This thread" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Answered approvals" }).click();
  const list = panel.getByRole("region", { name: "Answered approvals" });
  await expect.element(list).toBeVisible();
  return { thread, panel, list, asked, fixtures: fixtures.move() };
}

it("lists what was asked, how it ended, for whom and why, by day", async () => {
  const { thread, list, asked, fixtures } = await mountApprovals((thread) => [
    row(thread, {
      action: "rm -rf build",
      lead: { threadId: thread.id, title: "Shop release" },
      threadTitle: "Review the price fix",
      reason: "Claude could not rule out a dangerous removal",
      runtimeMode: "full-access",
      more: true,
    }),
    row(thread, { action: "one", outcome: "cancelled" }),
    row(thread, { action: "three", allowedEarlier: true }),
    row(thread, { action: "two", outcome: "expired", endedAt: "2026-11-01T14:02:00.000Z" }),
  ]);
  await using _app = fixtures;
  const first = list.getByRole("button", { name: /rm -rf build/ });
  await expect.element(first).toBeVisible();
  for (const part of [
    "Approved",
    "Run a command",
    ", waited 3m",
    "Helper “Review the price fix”, for “Shop release” · Full access",
    "Why: Claude could not rule out a dangerous removal",
    "rm -rf build and more",
  ])
    expect(first.element().textContent).toContain(part);
  const cancelled = list.getByRole("button", { name: /Cancelled/ });
  expect(cancelled.element().textContent).not.toContain("Why");
  await expect.element(list.getByRole("button", { name: /Expired/ })).toBeVisible();
  await expect
    .element(list.getByRole("button", { name: /^Allowed by your earlier choice.*three/ }))
    .toBeVisible();
  expect(list.getByRole("heading", { level: 4 }).elements()).toHaveLength(2);
  await expect.element(list.getByText(/not every kind is recognized/)).toBeVisible();
  expect(asked.at(-1)).toEqual({ threadId: thread.id });
});

it("covers all threads, searches, shows older ones, and goes back to what waits", async () => {
  const { panel, list, asked, fixtures } = await mountApprovals(
    (thread) => [row(thread, { action: "newer" })],
    (thread) => [row(thread, { action: "long ago" })],
  );
  await using _app = fixtures;
  await list.getByRole("button", { name: "Show older" }).click();
  await expect.element(list.getByRole("button", { name: /long ago/ })).toBeVisible();
  // Both are from one day, whose heading stands once.
  expect(list.getByRole("heading", { level: 4 }).elements()).toHaveLength(1);

  await panel.getByRole("button", { name: "Show threads: This thread" }).click();
  await page.getByRole("menuitemradio", { name: "All threads" }).click();
  await expect.element(list.getByRole("button", { name: /newer/ })).toBeVisible();
  expect(asked.at(-1)).toEqual({});

  await list.getByRole("button", { name: /newer/ }).element().focus();
  await userEvent.keyboard("{Escape}");
  await expect.element(list).not.toBeInTheDocument();
  await expect.element(panel.getByText("No questions are waiting on you")).toBeVisible();
});

it("opens the request in its chat, in a turn that was folded", async () => {
  const { fixtures, list } = await mountApprovals((thread) => [
    row(thread, {
      requestId: APPROVAL,
      runId: thread.runs[1]!.id,
      itemId: ITEM,
      action: "rm -rf build",
    }),
  ]);
  await using _app = fixtures;
  const inChat = page.getByRole("main").getByText(/the-rest-of-the-command/);
  await expect.element(inChat).not.toBeInTheDocument();
  await list.getByRole("button", { name: /rm -rf build/ }).click();
  await expect.element(inChat.first()).toBeInViewport();
});

it("says so when the chat does not have the request", async () => {
  const { fixtures, list } = await mountApprovals((thread) => [
    row(thread, { runId: thread.runs[1]!.id, itemId: ITEM, action: "gone" }),
  ]);
  await using _app = fixtures;
  await list.getByRole("button", { name: /gone/ }).click();
  await expect.element(page.getByText("The chat does not show this approval")).toBeVisible();
});
