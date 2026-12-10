import { expect, it } from "vite-plus/test";

import { render, type Screen } from "../test/render";

let abandoned: Screen | undefined;

// Stands in for a test that times out: its body never reaches the `await using` disposal.
it("leaves a rendered tree without disposing it", async () => {
  abandoned = await render(<p>abandoned tree</p>);
  expect(abandoned.container.isConnected).toBe(true);
});

it("starts with the previous test's undisposed tree already unmounted", async () => {
  expect(abandoned?.container.isConnected).toBe(false);
  await using screen = await render(<p>fresh tree</p>);
  await expect.element(screen.getByText("fresh tree")).toBeVisible();
  expect(document.body.textContent).not.toContain("abandoned tree");
});
