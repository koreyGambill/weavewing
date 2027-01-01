import { desktop, HOST } from "../../test/earlyStartDesktop";
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { __resetClientSettingsPersistenceForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it("names the app's own settings file when it can't be read, and starts once it is repaired", async () => {
  await using stack = new AsyncDisposableStack();
  const path = String.raw`C:\Users\me\.weave\userdata\client-settings.json`;
  let isRepaired = false;
  Object.assign(window.desktopBridge!, {
    getClientSettingsPath: async () => path,
    getClientSettings: async () => {
      if (!isRepaired)
        throw new Error("Desktop client settings read failed during decode-document");
      return { ...DEFAULT_CLIENT_SETTINGS, onboardingCompletedAt: "2026-01-01T00:00:00.000Z" };
    },
  });
  __resetClientSettingsPersistenceForTests();
  desktop.nameHost(HOST);
  stack.use(installFakeEnvironment([threadWithHistory("garden", 1)]));
  await page.viewport(1280, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));

  await expect.element(page.getByText("Could not read settings")).toBeVisible();
  await expect.element(page.getByText(/Repair it, or move it away/)).toBeVisible();
  await expect.element(page.getByText(path, { exact: true })).toBeVisible();
  expect(page.getByText(/decode-document/).query()).toBeNull();

  isRepaired = true;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect.element(page.getByRole("navigation", { name: "Threads" })).toBeVisible();
});
