import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { COMPOSER_DRAFT_STORAGE_KEY } from "~/composerDraftStore";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// Before the app is loaded, as an earlier page left it: each thread's box holds "continue".
vi.hoisted(() => {
  const draft = { prompt: "continue", attachments: [] };
  const names = ["received", "missing", "anew", "cleared"];
  const draftsByThreadKey = Object.fromEntries(
    names.map((name) => [`environment-render:${name}`, draft]),
  );
  const state = {
    draftsByThreadKey,
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
  };
  localStorage.setItem("weave:composer-drafts:v1", JSON.stringify({ state, version: 9 }));
});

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

const note = () => page.getByText("This text is already in the thread.");
const box = () => page.getByRole("textbox", { name: /^Message / });

/** Opens the thread, whose last message is `lastMessage`. */
async function open(name: string, lastMessage: string) {
  const stack = new AsyncDisposableStack();
  const history = threadWithHistory(name, 2);
  const items = history.items.map((item) =>
    item.type === "user_message" && item.id === `${name}-user-1`
      ? { ...item, text: lastMessage }
      : item,
  );
  stack.use(installFakeEnvironment([{ ...history, items }]));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${history.id}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(page.getByText(`Answer 1 for ${name}.`)).toBeVisible();
  await expect.element(box()).toHaveTextContent("continue");
  return stack;
}

it("says that a text left by an earlier page is already in the thread", async () => {
  await using _app = await open("received", "continue");
  await expect.element(note()).toBeVisible();
});

it("says nothing while the thread does not show that text", async () => {
  await using _app = await open("missing", "something else");
  await expect.element(note()).not.toBeInTheDocument();
});

it("says nothing about the same words typed anew", async () => {
  await using _app = await open("anew", "continue");
  await expect.element(note()).toBeVisible();
  await box().click();
  await userEvent.keyboard("{End}{Backspace}");
  await expect.element(note()).not.toBeInTheDocument();
  await userEvent.keyboard("e");
  await expect.element(box()).toHaveTextContent("continue");
  await expect.element(note()).not.toBeInTheDocument();
});

it("empties the box for good with Clear", async () => {
  await using _app = await open("cleared", "continue");
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect.element(note()).not.toBeInTheDocument();
  await expect.element(box()).not.toHaveTextContent("continue");
  await vi.waitFor(() =>
    expect(localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).not.toContain(":cleared"),
  );
});
