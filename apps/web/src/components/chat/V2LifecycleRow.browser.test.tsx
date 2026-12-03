import { describeHandoffCarry } from "@t3tools/client-runtime/handoff";
import {
  EnvironmentId,
  ProviderInstanceId,
  type OrchestrationV2HandoffCarry,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { V2LifecycleRow } from "./V2LifecycleRow";

type HandoffItem = Extract<OrchestrationV2TurnItem, { type: "handoff" }>;

const at = "2026-12-02T08:00:00.000Z";
const handoffItem = (status: HandoffItem["status"], carry?: OrchestrationV2HandoffCarry) =>
  ({
    id: "handoff-item",
    threadId: "thread-1",
    runId: null,
    nodeId: null,
    providerThreadId: "provider-thread-2",
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 9,
    status,
    title: "Provider handoff",
    startedAt: at,
    completedAt: at,
    updatedAt: at,
    type: "handoff",
    contextHandoffId: "handoff-1",
    fromProviderThreadIds: ["provider-thread-1"],
    toProviderThreadId: "provider-thread-2",
    fromProviderInstanceIds: [ProviderInstanceId.make("codex")],
    toProviderInstanceId: ProviderInstanceId.make("claudeAgent"),
    strategy: "full_thread_summary",
    ...(carry === undefined ? {} : { carry }),
  }) as unknown as HandoffItem;

const row = (item: HandoffItem) => (
  <V2LifecycleRow
    item={item}
    environmentId={EnvironmentId.make("environment-1")}
    runs={[]}
    onOpenThread={() => {}}
  />
);

const covered = { coveredItems: 214 };
const CARRY_STATES: ReadonlyArray<
  readonly [HandoffItem["status"], OrchestrationV2HandoffCarry, boolean]
> = [
  ["completed", { mode: "whole", ...covered, omittedItems: 0, estimatedTokens: 61_000 }, false],
  ["completed", { mode: "messages", ...covered, omittedItems: 34, omittedToolItems: 34 }, false],
  ["completed", { mode: "recent", recentTokens: 32_000, ...covered, omittedItems: 156 }, false],
  ["running", { mode: "summary", ...covered }, false],
  ["completed", { mode: "summary", ...covered, estimatedTokens: 1_200 }, false],
  [
    "completed",
    { mode: "summary", ...covered, omittedItems: 40, omittedToolItems: 40, fellBack: true },
    true,
  ],
  [
    "completed",
    { mode: "whole", ...covered, omittedItems: 40, omittedToolItems: 40, fellBack: true },
    true,
  ],
];

it("shows what a handoff carried under its row, in danger tone when it fell back", async () => {
  await using screen = await render(row(handoffItem("completed")));
  await expect.element(screen.getByText("Context handoff")).toBeVisible();
  // An item from an older server keeps the single-line row.
  expect(screen.container.textContent).not.toMatch(/items|didn't fit/);

  for (const [status, carry, danger] of CARRY_STATES) {
    const item = handoffItem(status, carry);
    await screen.rerender(row(item));
    const line = screen.getByText(describeHandoffCarry(item)!.join(" · "), { exact: true });
    await expect.element(line).toBeVisible();
    expect(line.element().closest(".text-destructive") !== null).toBe(danger);
    if (status === "running") {
      expect(screen.container.getAnimations({ subtree: true })).toEqual([]);
    }
  }
});

it("gives the exact counts behind a carry line on hover", async () => {
  const item = handoffItem("completed", {
    mode: "recent",
    recentTokens: 32_000,
    coveredItems: 1_214,
    omittedItems: 1_156,
    omittedToolItems: 900,
    estimatedTokens: 31_400,
  });
  await using screen = await render(row(item));
  await userEvent.hover(screen.getByText(describeHandoffCarry(item)!.join(" · ")));
  await expect.element(page.getByText("1,214 items in the conversation")).toBeVisible();
  await expect.element(page.getByText("58 handed off, 1,156 left out")).toBeVisible();
  await expect.element(page.getByText("900 of those left out are tool results")).toBeVisible();
  await expect.element(page.getByText("About 31,400 tokens handed off")).toBeVisible();
});
