import { expect } from "e2e";

import { test, WEB } from "./weave.ts";

test("Drag a sidebar chat and return to its host", WEB, async ({ weave, app, screen, browser }) => {
  const project = await weave.project("Release workspace");
  const other = await weave.thread({
    project,
    title: "Review changes",
    messages: ["Check the release"],
  });
  const host = await weave.thread({
    project,
    title: "Plan launch",
    messages: ["Prepare the release"],
  });
  await weave.open(host);
  await screen.getByRole("region", "Conversation", { exact: true }).waitFor({ timeout: 120000 });
  await screen.getByRole("textbox").fill("Keep this draft");
  await expect(screen.getByText("Review changes", { exact: true }).first()).toBeVisible();
  const pt = await browser.evaluate(() => {
    const item = Array.from(document.querySelectorAll("[data-thread-item]")).find(
      (row) => row.textContent?.includes("Review changes") && row.getBoundingClientRect().width > 0,
    );
    const tile = document.querySelector("[data-thread-tile-drop]");
    if (!item || !tile) throw Error("Missing drag source or target");
    const r = item.getBoundingClientRect(),
      b = tile.getBoundingClientRect();
    return {
      x: r.left + 30,
      y: r.top + r.height / 2,
      tx: b.right - 22,
      ty: b.top + b.height * 0.42,
    };
  });
  await browser.mouse.move(pt.x, pt.y);
  await browser.mouse.down();
  for (let i = 1; i <= 18; i++)
    await browser.mouse.move(pt.x + ((pt.tx - pt.x) * i) / 18, pt.y + ((pt.ty - pt.y) * i) / 18);
  await expect
    .poll(() => browser.evaluate(() => !!document.querySelector("[data-tile-drop-preview]")))
    .toBe(true);
  await app.screenshot("preview");
  const labelFits = await browser.evaluate(() => {
    const label = Array.from(document.querySelectorAll('body > [aria-hidden="true"]')).find(
      (node) => node.textContent === "Review changes",
    );
    return (label?.getBoundingClientRect().right ?? Infinity) <= window.innerWidth;
  });
  await browser.mouse.up();
  expect(labelFits).toBe(true);
  const change = screen.getByRole("button", "Switch workspace to Review changes");
  await expect(change).toBeVisible();
  await expect
    .poll(() => browser.evaluate(() => decodeURIComponent(location.pathname)))
    .toContain(host.threadId);
  await expect(screen.getByText("Keep this draft").first()).toBeVisible();
  await app.screenshot("dropped");
  await change.tap();
  await expect
    .poll(() => browser.evaluate(() => decodeURIComponent(location.pathname)))
    .toContain(other.threadId);
  await app.screenshot("switched");
  await browser.evaluate(() => {
    history.back();
    return null;
  });
  await expect(change).toBeVisible();
  await expect
    .poll(() => browser.evaluate(() => decodeURIComponent(location.pathname)))
    .toContain(host.threadId);
  await expect(screen.getByText("Keep this draft").first()).toBeVisible();
  await app.screenshot("restored");
});
