import "~/index.css";

import { RuntimeRequestId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { PendingApproval } from "../../session-logic";
import { ApprovalCard } from "./ApprovalCard";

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
