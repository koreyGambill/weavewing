import { EnvironmentId, ScheduledTaskId, ThreadId } from "@weave/contracts";
import { createRef } from "react";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

const state = vi.hoisted(() => ({ cancelWake: vi.fn() }));

vi.mock(import("../automations/useAutomations"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAutomationActions: (() => ({
    canOperate: true,
    busy: false,
    cancelWake: state.cancelWake,
  })) as never,
}));
vi.mock(import("~/hooks/useSettings"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentSettings: (() => ({ timestampFormat: "24-hour" })) as never,
}));

import { render } from "../../../test/render";
import { ComposerRowWakeChip } from "./threadComposerRowChips";

it("shows a thread's wakes with what each waits on, and cancels one", async () => {
  state.cancelWake.mockReset();
  const deploy = {
    id: ScheduledTaskId.make("wake:deploy"),
    title: "Check the deploy",
    // Far ahead of any clock the test runs under, which the chip's minute tick reads.
    at: "2099-01-01T00:00:00.000Z",
    event: null,
    failed: null,
  };
  const review = {
    id: ScheduledTaskId.make("wake:review"),
    title: "Merge after review",
    at: null,
    event: "When task review finishes",
    failed: null,
  };
  await using screen = await render(
    <ComposerRowWakeChip
      ref={createRef()}
      threadRef={{ environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("t") }}
      wakes={[deploy, review]}
    />,
  );
  const chip = screen.getByRole("button", { name: /^2 wakes: Check the deploy/ });
  await expect.element(chip).toBeVisible();
  expect(chip.element().textContent).toMatch(/^2\W+in \d+d$/);
  await chip.click();
  await page.getByRole("menuitem", { name: /Merge after review/ }).click();
  await expect.element(page.getByText("When task review finishes").last()).toBeVisible();
  await page.getByRole("menuitem", { name: "Cancel wake" }).click();
  expect(state.cancelWake.mock.calls).toEqual([[review]]);
});

it("shows why a wake failed and dismisses it", async () => {
  state.cancelWake.mockReset();
  const failed = {
    id: ScheduledTaskId.make("wake:failed"),
    title: "Check the deploy",
    at: "2099-01-01T00:00:00.000Z",
    event: null,
    failed: "Provider unavailable",
  };
  await using screen = await render(
    <ComposerRowWakeChip
      ref={createRef()}
      threadRef={{ environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("t") }}
      wakes={[failed]}
    />,
  );
  const chip = screen.getByRole("button", { name: "Wake: Check the deploy (Failed)" });
  await chip.click();
  await page.getByRole("menuitem", { name: /Check the deploy/ }).click();
  await expect.element(page.getByText("Provider unavailable")).toBeVisible();
  await page.getByRole("menuitem", { name: "Dismiss" }).click();
  expect(state.cancelWake.mock.calls).toEqual([[failed]]);
});

it("fits a conditional wake's title and condition inside the popover", async () => {
  const timed = {
    id: ScheduledTaskId.make("wake:timed"),
    title: "By-eye check of the wakes popover after the fix lands",
    at: "2099-01-01T00:00:00.000Z",
    event: null,
    failed: null,
  };
  const conditional = {
    id: ScheduledTaskId.make("wake:conditional"),
    title: "Link expiry investigation done",
    at: null,
    event: "When task Investigate: same-computer link expired after the pairing refresh finishes",
    failed: null,
  };
  await using screen = await render(
    <ComposerRowWakeChip
      ref={createRef()}
      threadRef={{ environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("t") }}
      wakes={[timed, conditional]}
    />,
  );
  await screen.getByRole("button", { name: /^2 wakes:/ }).click();
  const row = page.getByRole("menuitem", { name: /Link expiry investigation done/ });
  await expect.element(row).toBeVisible();
  const rowBox = row.element().getBoundingClientRect();
  const title = row.getByText("Link expiry investigation done").element();
  const condition = row.getByText(/^when task Investigate: same-computer/).element();
  expect(title.getBoundingClientRect().width).toBeGreaterThan(40);
  expect(condition.getBoundingClientRect().left).toBeGreaterThan(
    title.getBoundingClientRect().left,
  );
  for (const child of row.element().children) {
    expect(child.getBoundingClientRect().right).toBeLessThanOrEqual(rowBox.right);
  }
  expect(condition.scrollWidth).toBeGreaterThan(condition.clientWidth);
  expect(getComputedStyle(condition).textOverflow).toBe("ellipsis");
});
