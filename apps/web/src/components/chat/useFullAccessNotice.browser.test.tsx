import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@weave/client-runtime/environment";
import {
  DEFAULT_SERVER_SETTINGS,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  ThreadId,
  WS_METHODS,
} from "@weave/contracts";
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
  CODEX_PROVIDER,
  emitThreadShell,
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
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

type Options = NonNullable<Parameters<typeof installFakeEnvironment>[1]>;

/** Opens the app of a newcomer on a draft, or on `thread`, and records what it saves. */
async function open(
  name: string,
  options: Options & {
    readonly threads?: ReadonlyArray<FakeThread>;
    readonly thread?: ThreadId;
    readonly refuses?: "settings" | "threads";
    /** Another device writes first, so the server leaves the threads alone. */
    readonly startsMeanwhile?: true;
  } = {},
) {
  const { threads = [], thread, refuses, startsMeanwhile, ...environment } = options;
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment(threads, { awaitsFirstMessage: true, ...environment }));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const patches: ServerSettingsPatch[] = [];
  const save = (input: { readonly patch: ServerSettingsPatch }) =>
    Effect.suspend(() => {
      patches.push(input.patch);
      if (refuses === "settings") return Effect.interrupt;
      const { defaultRuntimeMode, fullAccessExplained } = input.patch;
      const saved = {
        ...(defaultRuntimeMode === undefined ? {} : { defaultRuntimeMode }),
        ...(fullAccessExplained === undefined ? {} : { fullAccessExplained }),
      };
      setFakeServerSettings(saved);
      return Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, ...saved });
    });
  stack.use(answerRpc(WS_METHODS.serverUpdateSettings, save as never));
  const changed: unknown[] = [];
  const dispatch = (command: OrchestrationV2Command) =>
    Effect.suspend(() => {
      if (command.type === "thread.runtime-mode.set" && command.onlyIfUnused === true) {
        const { runtimeMode, threadId } = command;
        changed.push([threadId, runtimeMode]);
        const target = threads.find(({ id }) => id === threadId);
        const change = startsMeanwhile ? { itemCount: 1 } : { runtimeMode };
        if (target && refuses === undefined)
          void emitThreadShell({ ...target, shell: { ...target.shell, ...change } });
      }
      return refuses === "threads" ? Effect.interrupt : Effect.succeed({ sequence: 1 });
    });
  stack.use(answerRpc(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, dispatch as never));
  const draftId = DraftId.make(`draft-${name}`);
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make(`thread-${name}`),
    });
  const path = thread === undefined ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  // AppRoot brings its own router.
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  return { stack: stack.move(), patches, changed };
}

/** A thread without a message, like the one a server opens by itself. */
const untouched = (id: string): FakeThread => ({
  id: ThreadId.make(id),
  title: "New thread",
  runs: [],
  items: [],
  shell: { createdBy: "system", creationSource: "server" },
});

const notice = () => page.getByText("The agent doesn't ask first.");
const permissions = (label: string) => page.getByRole("button", { name: `Permissions: ${label}` });

const askFirst = () => page.getByRole("button", { name: "Ask me first" });
const NOW_ASKS = { defaultRuntimeMode: "approval-required" };
const EXPLAINED = { fullAccessExplained: true };

it("lets a newcomer be asked first, in this thread and in new ones", async () => {
  const app = await open("asks-first");
  await using _app = app.stack;
  await expect.element(notice()).toBeVisible();
  await expect.element(permissions("Full access")).toBeVisible();

  await userEvent.click(askFirst());
  await expect.element(permissions("Supervised")).toBeVisible();
  await expect.element(notice()).not.toBeInTheDocument();
  await expect
    .element(page.getByText("This thread and your default for new ones are Supervised now."))
    .toBeVisible();
  expect(app.patches).toEqual([NOW_ASKS, EXPLAINED]);
});

it("makes every untouched thread the server holds ask first, not only this window", async () => {
  const [here, other] = [untouched("opened-by-server"), untouched("opened-elsewhere")];
  const app = await open("stored", { threads: [here, other], thread: here.id });
  await using _app = app.stack;
  await userEvent.click(askFirst());
  await expect
    .element(page.getByText("This thread and your default for new ones are Supervised now."))
    .toBeVisible();
  expect(app.patches).toEqual([NOW_ASKS, EXPLAINED]);
  expect(app.changed).toHaveLength(2);
  expect(app.changed).toEqual(
    expect.arrayContaining([
      [here.id, "approval-required"],
      [other.id, "approval-required"],
    ]),
  );
});

it.each(["settings", "threads"] as const)(
  "names the computer and comes back when its %s could not be changed",
  async (refuses) => {
    const thread = untouched(`refuses-${refuses}`);
    const app = await open(refuses, { refuses, threads: [thread], thread: thread.id });
    await using _app = app.stack;
    await userEvent.click(askFirst());
    await expect
      .element(page.getByText("Could not change everything on Render scenarios.", { exact: false }))
      .toBeVisible();
    await expect.element(askFirst()).toBeVisible();
    expect(app.patches).not.toContainEqual(EXPLAINED);
  },
);

it("offers no question to an agent that may not ask", async () => {
  const cursor = { ...CODEX_PROVIDER, displayName: "Cursor", asksForApproval: false };
  const app = await open("cannot-ask", { providers: [cursor] });
  await using _app = app.stack;
  await expect
    .element(page.getByText("Cursor decides by itself when to ask.", { exact: false }))
    .toBeVisible();
  await expect.element(askFirst()).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Close", exact: true }));
  await expect.element(notice()).not.toBeInTheDocument();
  await vi.waitFor(() => expect(app.patches).toEqual([EXPLAINED]));
});

it("changes no permission when a newcomer keeps full access", async () => {
  const app = await open("keeps");
  await using _app = app.stack;
  await userEvent.click(page.getByRole("button", { name: "Keep", exact: true }));
  await expect.element(notice()).not.toBeInTheDocument();
  await expect.element(permissions("Full access")).toBeVisible();
  await vi.waitFor(() => expect(app.patches).toEqual([EXPLAINED]));
});

it("stays when Enter sends nothing", async () => {
  const app = await open("empty-box");
  await using _app = app.stack;
  await expect.element(notice()).toBeVisible();
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");
  await expect.element(notice()).toBeVisible();
  expect(app.patches).toEqual([]);
});

it("never explains it where somebody has written before", async () => {
  const app = await open("has-threads", { awaitsFirstMessage: false });
  await using _app = app.stack;
  await expect.element(permissions("Full access")).toBeVisible();
  await expect.element(notice()).not.toBeInTheDocument();
});

// Last, because a sent message ends the notice for the rest of the page.
it("says that a thread somebody has started meanwhile keeps full access", async () => {
  const thread = untouched("started-elsewhere");
  const app = await open("meanwhile", {
    startsMeanwhile: true,
    threads: [thread],
    thread: thread.id,
  });
  await using _app = app.stack;
  await userEvent.click(askFirst());
  await expect
    .element(page.getByText("This one had already started with Full access", { exact: false }))
    .toBeVisible();
  expect(app.patches).toEqual([NOW_ASKS, EXPLAINED]);
});
