import "~/index.css";

import { RuntimeRequestId } from "@weave/contracts";
import { approvalChoices, repeatCommand } from "@weave/shared/waitingApprovals";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import type { PendingApproval } from "../../session-logic";
import { ApprovalCard, ApprovalStatusBadge } from "./ApprovalCard";

const approval: PendingApproval = {
  requestId: RuntimeRequestId.make("discuss-me"),
  requestKind: "command",
  createdAt: "2026-11-30T00:00:00.000Z",
  detail: "rm -rf build",
  purpose: "Clear stale build output",
  responseCapability: "live",
  supportsDiscuss: true,
};

it("discusses with an optional note: Enter sends, Escape closes back to Discuss", async () => {
  const onRespond = vi.fn(async () => undefined);
  await using screen = await render(
    <ApprovalCard approval={approval} status="waiting" onRespond={onRespond} />,
  );
  const discuss = screen.getByRole("button", { name: "Discuss", exact: true });
  await userEvent.click(discuss);
  const note = screen.getByRole("textbox", { name: "What to ask about this command" });
  await expect.element(note).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(note).not.toBeInTheDocument();
  await expect.element(discuss).toHaveFocus();
  expect(onRespond).not.toHaveBeenCalled();

  await userEvent.keyboard("{Enter}");
  await userEvent.keyboard("Why delete it?{Shift>}{Enter}{/Shift}Is it tracked?{Enter}");
  expect(onRespond).toHaveBeenCalledWith("discuss", "Why delete it?\nIs it tracked?");

  await userEvent.click(discuss);
  await userEvent.keyboard("{Enter}");
  expect(onRespond).toHaveBeenLastCalledWith("discuss", undefined);
});

it("keeps a refused Discuss note and puts focus back in it", async () => {
  const onRespond = vi.fn(async () => AsyncResult.failure(Cause.fail(new Error("Offline"))));
  await using screen = await render(
    <ApprovalCard approval={approval} status="waiting" onRespond={onRespond} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Discuss", exact: true }));
  await userEvent.keyboard("Is it tracked?");
  await userEvent.click(screen.getByRole("button", { name: "Discuss", exact: true }));
  expect(onRespond).toHaveBeenCalledWith("discuss", "Is it tracked?");
  const note = screen.getByRole("textbox", { name: "What to ask about this command" });
  await expect.element(note).toHaveValue("Is it tracked?");
  await expect.element(note).toHaveFocus();
});

const options = [
  { decision: "accept" as const, label: "Approve" },
  { decision: "decline" as const, label: "Decline" },
  {
    decision: "acceptForSession" as const,
    label: "Always allow this session",
    allows: "Allows commands that start with “rm”.",
    lasts: "Lasts until the agent's process ends.",
  },
];
const grant = "Allows commands that start with “rm”. Lasts until the agent's process ends.";

it("says what always allowing covers before the choice, and in the record after it", async () => {
  await using screen = await render(
    <ApprovalCard approval={{ ...approval, options }} status="waiting" onRespond={vi.fn()} />,
  );
  const note = screen.getByText(grant, { exact: false });
  await expect.element(note).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Always allow this session" }))
    .toHaveAccessibleDescription(grant);
  const command = screen.getByLabelText("Command", { exact: true }).element();
  const noteBox = note.element().getBoundingClientRect();
  expect(noteBox.top).toBeGreaterThanOrEqual(command.getBoundingClientRect().bottom);
  for (const button of screen.getByRole("button").elements()) {
    expect(noteBox.bottom).toBeLessThanOrEqual(button.getBoundingClientRect().top);
  }

  await using record = await render(
    <ApprovalStatusBadge status="always-allowed" offers={{ options }} />,
  );
  await userEvent.hover(record.getByText("Always allowed"));
  await expect.element(page.getByText(grant, { exact: true }).last()).toBeVisible();
});

it("offers this command and all commands apart, and sends which one was chosen", async () => {
  const onRespond = vi.fn(async () => undefined);
  const lasts = "Ends with a restart.";
  await using screen = await render(
    <ApprovalCard
      approval={{
        ...approval,
        options: approvalChoices({ kind: "command", lasts }),
        repeat: repeatCommand("rm -rf build", lasts),
      }}
      status="waiting"
      onRespond={onRespond}
    />,
  );
  expect(
    screen
      .getByRole("button")
      .elements()
      .map((button) => button.textContent),
  ).toEqual([
    "Approve once",
    "Discuss",
    "Decline",
    "Always allow this command",
    "Allow all commands",
    "Cancel",
  ]);
  await expect.element(screen.getByText("Both end with a restart.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Always allow this command" }));
  await userEvent.click(screen.getByRole("button", { name: "Allow all commands" }));
  await userEvent.click(screen.getByRole("button", { name: "Approve once" }));
  expect(onRespond.mock.calls).toEqual([
    ["accept", undefined, true],
    ["acceptForSession"],
    ["accept"],
  ]);
});

it("claims nothing about always allowing where the provider does not say", async () => {
  await using screen = await render(
    <ApprovalCard approval={approval} status="waiting" onRespond={vi.fn()} />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Always allow this session" }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("Lasts until");
});

const PLACES = [
  { place: "in a wide window", width: 1440, style: { top: 300 } },
  { place: "on a phone, where the buttons wrap", width: 390, style: { top: 300 } },
  { place: "without room below", width: 390, style: { bottom: 0 } },
];

const bottomOf = (buttons: ReadonlyArray<Element>) =>
  Math.max(...buttons.map((button) => button.getBoundingClientRect().bottom));

it.each(PLACES)(
  "keeps the command and the buttons in sight $place while saying why it asks",
  async ({ width, style }) => {
    await page.viewport(width, 700);
    await using screen = await render(
      <div className="absolute inset-x-0" style={style}>
        <ApprovalCard
          approval={{ ...approval, fullAccessOverride: "ask_rule" }}
          status="waiting"
          onRespond={async () => undefined}
        />
      </div>,
    );
    const lowest = bottomOf(screen.getByRole("button").elements());
    await userEvent.click(screen.getByRole("button", { name: "Why am I being asked this?" }));
    const why = page.getByRole("dialog", { name: "Why am I being asked this?" });
    await expect
      .poll(() => why.query()?.getBoundingClientRect().top ?? -1)
      .toBeGreaterThanOrEqual(lowest);
  },
);

it.each(PLACES)(
  "keeps the command readable $place while a button's hint is open",
  async ({ width, style }) => {
    await page.viewport(width, 700);
    await using screen = await render(
      <div className="absolute inset-x-0" style={style}>
        <ApprovalCard approval={approval} status="waiting" onRespond={async () => undefined} />
      </div>,
    );
    const command = screen.getByLabelText("Command", { exact: true }).element();
    const buttons = screen.getByRole("button").elements() as HTMLElement[];
    const hints = [
      "Let the agent do this once",
      "Ask the agent",
      "Refuse it",
      "Always allow",
      "Cancel",
    ];
    expect(buttons).toHaveLength(hints.length);
    const lowest = bottomOf(buttons);
    expect(command.getBoundingClientRect().bottom).toBeLessThan(lowest);
    await act(() => (command as HTMLElement).focus());
    for (const [index, button] of buttons.entries()) {
      await userEvent.keyboard("{Tab}");
      await expect.element(page.elementLocator(button)).toHaveFocus();
      await expect
        .poll(() => {
          const popup = [...document.querySelectorAll("[data-slot=tooltip-popup]")].find(
            (element) => element.textContent?.startsWith(hints[index]!),
          );
          return popup?.getBoundingClientRect().top ?? -1;
        })
        .toBeGreaterThanOrEqual(lowest);
    }
  },
);
