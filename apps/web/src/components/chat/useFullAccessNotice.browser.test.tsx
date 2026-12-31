import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@weave/client-runtime/environment";
import { DEFAULT_SERVER_SETTINGS, ThreadId, WS_METHODS } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS, type ServerSettingsPatch } from "@weave/contracts/settings";
import * as Effect from "effect/Effect";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  setFakeServerSettings,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// Only the network is fake: the app connects, subscribes and renders as it does for a user.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [original, fake, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...original, layer: Layer.succeed(original.ConnectionDriver, fake.fakeDriver) };
  },
);

async function openDraft(name: string, options: { readonly awaitsFirstMessage: boolean }) {
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([], options));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const patches: ServerSettingsPatch[] = [];
  const save = (input: { readonly patch: ServerSettingsPatch }) =>
    Effect.sync(() => {
      patches.push(input.patch);
      const { defaultRuntimeMode, fullAccessExplained } = input.patch;
      const saved = {
        ...(defaultRuntimeMode === undefined ? {} : { defaultRuntimeMode }),
        ...(fullAccessExplained === undefined ? {} : { fullAccessExplained }),
      };
      setFakeServerSettings(saved);
      return { ...DEFAULT_SERVER_SETTINGS, ...saved };
    });
  stack.use(answerRpc(WS_METHODS.serverUpdateSettings, save as never));
  const draftId = DraftId.make(`draft-${name}`);
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make(`thread-${name}`),
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  // AppRoot brings its own router.
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  return { stack: stack.move(), patches };
}

const notice = () => page.getByText("The agent doesn't ask first.");
const permissions = (label: string) => page.getByRole("button", { name: `Permissions: ${label}` });

it("lets a newcomer be asked first, in this thread and in new ones", async () => {
  const app = await openDraft("asks-first", { awaitsFirstMessage: true });
  await using _app = app.stack;
  await expect.element(notice()).toBeVisible();
  await expect.element(permissions("Full access")).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Ask me first" }));
  await expect.element(permissions("Supervised")).toBeVisible();
  await expect.element(notice()).not.toBeInTheDocument();
  await expect
    .element(page.getByText("Agents now ask first, in this thread and in new ones."))
    .toBeVisible();
  expect(app.patches).toEqual([
    { fullAccessExplained: true, defaultRuntimeMode: "approval-required" },
  ]);
});

it("changes no permission when a newcomer keeps full access", async () => {
  const app = await openDraft("keeps", { awaitsFirstMessage: true });
  await using _app = app.stack;
  await userEvent.click(page.getByRole("button", { name: "Keep", exact: true }));
  await expect.element(notice()).not.toBeInTheDocument();
  await expect.element(permissions("Full access")).toBeVisible();
  await vi.waitFor(() => expect(app.patches).toEqual([{ fullAccessExplained: true }]));
});

it("never explains it where somebody has written before", async () => {
  const app = await openDraft("has-threads", { awaitsFirstMessage: false });
  await using _app = app.stack;
  await expect.element(permissions("Full access")).toBeVisible();
  await expect.element(notice()).not.toBeInTheDocument();
});
