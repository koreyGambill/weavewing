import { expect } from "e2e";

import { test, WEB } from "./weave.ts";

test("Automation editor accepts a cron expression", WEB, async ({ weave, app, screen }) => {
  await weave.project("demo");
  await weave.open("/settings/scheduled-tasks");

  await screen.getByRole("button", "New task").tap();
  await screen.getByRole("button", "Cron").tap();
  const expression = screen.getByRole("textbox", "Cron expression");
  await expression.fill("*/5 * * * *");
  await expect(expression).toBeVisible();
  await app.screenshot("cron-schedule");
});
