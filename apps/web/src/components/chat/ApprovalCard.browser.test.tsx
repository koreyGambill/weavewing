import "~/index.css";

import { RuntimeRequestId } from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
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
  await expect.element(screen.getByText(grant, { exact: false })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Always allow this session" }))
    .toHaveAccessibleDescription(grant);

  await using record = await render(
    <ApprovalStatusBadge status="always-allowed" options={options} />,
  );
  await userEvent.hover(record.getByText("Always allowed"));
  await expect.element(page.getByText(grant, { exact: true }).last()).toBeVisible();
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
