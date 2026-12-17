import { expect } from "e2e";

import { test, WEB } from "./weave.ts";

test(
  "Completed replies expose a bounded summary handoff",
  WEB,
  async ({ weave, app, screen, browser }) => {
    const project = await weave.project("Handoff proof");
    const thread = await weave.thread({
      project,
      title: "Conversation to hand off",
      messages: ["Show the completed reply."],
    });
    await weave.open(thread);
    await screen.getByRole("region", "Conversation", { exact: true }).waitFor({ timeout: 120_000 });
    await app.screenshot("handoff-actions");
    await screen
      .getByRole("button", "Hand off, fork, side chat, or location", { exact: true })
      .tap();
    await expect(screen.getByRole("menuitem", "Hand off", { exact: true })).toBeVisible();
    await app.screenshot("composer-conversation-menu");
    await browser.keyboard.press("Escape");
    const fromReply = screen.getByRole("button", "Hand off from here", { exact: true });
    await expect(fromReply).toBeVisible();
    await fromReply.tap();
    await expect(screen.getByRole("button", "Summary model", { exact: true })).toBeVisible();
    await app.screenshot("bounded-summary-dialog");
  },
);
