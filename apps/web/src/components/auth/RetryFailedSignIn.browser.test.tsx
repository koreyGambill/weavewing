import { createMemoryHistory } from "@tanstack/react-router";
import type { DesktopBridge } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { fakeTimers, render } from "../../../test/render";
import { RETRY_SIGN_IN_AFTER_MS, RetryFailedSignIn } from "./RetryFailedSignIn";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

it("leaves the error page by itself once the server answers the sign-in, but not a refusal", async () => {
  using _server = installFakeEnvironment([threadWithHistory("saved", 1)]);
  const settings = getClientSettings();
  using _settings = { [Symbol.dispose]: () => __setClientSettingsForTests(settings) };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  let status = 401;
  let asked = 0;
  const serve = globalThis.fetch;
  using _fetch = {
    [Symbol.dispose]: () => void (globalThis.fetch = serve),
  };
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), origin);
    if (pathname !== "/api/auth/session" || status === 200) return serve(input, init);
    asked += 1;
    return Response.json({}, { status });
  };
  await page.viewport(1440, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(/HTTP 401/).first()).toBeVisible();
  await expect.element(page.getByText(/Still trying/)).not.toBeInTheDocument();

  using _timers = fakeTimers({ shouldAdvanceTime: true });
  status = 500;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.element(page.getByText(/HTTP 500\)\. Still trying\./).first()).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Try again" })).toBeVisible();
  const redraw = vi.spyOn(router, "invalidate");
  const before = asked;
  await vi.advanceTimersByTimeAsync(RETRY_SIGN_IN_AFTER_MS);
  await vi.waitFor(() => expect(asked).toBe(before + 1));
  // Drawing the page again would ask a second time here, before the next try is due.
  await vi.advanceTimersByTimeAsync(RETRY_SIGN_IN_AFTER_MS - 1_000);
  expect(asked).toBe(before + 1);
  status = 200;
  await vi.advanceTimersByTimeAsync(RETRY_SIGN_IN_AFTER_MS);
  await expect.element(page.getByRole("navigation", { name: "Threads" })).toBeVisible();
  await expect.element(page.getByText("Something went wrong.")).not.toBeInTheDocument();
  // The try that failed left the page as it was, with its focus and any selected text.
  expect(redraw).toHaveBeenCalledOnce();
});

it("tries at a calm pace, at once when the desktop app reports its server, and never twice at a time", async () => {
  using _timers = fakeTimers();
  let reportReady = () => {};
  const stopListening = vi.fn();
  const bridge: Partial<DesktopBridge> = {
    onLocalEnvironmentReady: (listener) => {
      reportReady = listener;
      return stopListening;
    },
  };
  vi.stubGlobal("desktopBridge", bridge);
  try {
    let answer = () => {};
    const retry = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    const screen = await render(<RetryFailedSignIn onRetry={retry} />);
    await vi.advanceTimersByTimeAsync(RETRY_SIGN_IN_AFTER_MS - 1);
    expect(retry).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(retry).toHaveBeenCalledTimes(1);
    reportReady();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(retry).toHaveBeenCalledTimes(1);
    answer();
    await vi.advanceTimersByTimeAsync(0);
    reportReady();
    expect(retry).toHaveBeenCalledTimes(2);
    answer();
    await vi.advanceTimersByTimeAsync(0);
    await screen.unmount();
    expect(stopListening).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(retry).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
