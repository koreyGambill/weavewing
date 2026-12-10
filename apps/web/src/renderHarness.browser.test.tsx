import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, render, stubGlobal, type Screen } from "../test/render";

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

// Stands in for a test that times out while holding fake timers and a stubbed global.
it("leaves fake timers and a stubbed global without disposing them", () => {
  fakeTimers();
  stubGlobal("__abandonedStub", 1);
  expect(vi.isFakeTimers()).toBe(true);
  expect(Reflect.has(globalThis, "__abandonedStub")).toBe(true);
});

it("starts with the previous test's fake timers and stub already restored", () => {
  expect(vi.isFakeTimers()).toBe(false);
  expect(Reflect.has(globalThis, "__abandonedStub")).toBe(false);
});
