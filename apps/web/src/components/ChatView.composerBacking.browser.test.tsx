import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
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

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

/** Frosted glass, or a fully opaque background. */
function hidesWhatIsBehind(element: Element) {
  const { backdropFilter, backgroundColor } = getComputedStyle(element);
  if (backdropFilter.includes("blur(")) return true;
  return (
    backgroundColor !== "transparent" &&
    !backgroundColor.startsWith("rgba") &&
    !backgroundColor.includes("/")
  );
}

it("backs the strip under the composer so the timeline never reads through it", async () => {
  const thread = threadWithHistory("composer-backing", 12);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  await expect
    .element(page.getByRole("button", { name: "Submit message", exact: true }))
    .toBeInTheDocument();
  const overlay = document.querySelector("[data-chat-composer-overlay]")!;
  const shell = overlay.querySelector('[data-slot="composer-shell"]')!;
  const overlayBottom = overlay.getBoundingClientRect().bottom;
  // Everything the overlay lays out under the composer card, down to the chat column's bottom.
  const below = [...overlay.querySelectorAll("*")].filter((element) => {
    const box = element.getBoundingClientRect();
    return (
      box.height > 0 &&
      box.top >= shell.getBoundingClientRect().bottom - 0.5 &&
      box.bottom <= overlayBottom + 0.5 &&
      !shell.contains(element)
    );
  });
  expect(below.length).toBeGreaterThan(0);
  for (const element of below) {
    expect(hidesWhatIsBehind(element), element.outerHTML.slice(0, 120)).toBe(true);
  }
});
