import { expect } from "e2e";

import { test, WEB } from "./weave.ts";

test(
  "A seeded thread opens by its link and shows its history",
  WEB,
  async ({ weave, app, screen }) => {
    const project = await weave.project("demo");
    const thread = await weave.thread({
      project,
      title: "Earlier work",
      messages: ["first", "second"],
    });
    await weave.open(thread);

    await expect(screen.getByText("second fixture turn complete", { exact: false })).toBeVisible();
    await app.screenshot("thread");
  },
);
