import { createMemoryHistory } from "@tanstack/react-router";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CHAT_REPLAY_TOKEN_CHOICES,
  WS_METHODS,
  type ChatReplayPriority,
  type ThreadChatReplayPreview,
} from "@weave/contracts";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
} from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform takes seconds; importing it here keeps
// that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { getRouter } from "~/router";
import { environmentSession } from "~/state/session";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  setFakeServerSettings,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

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

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

type SettingsPatch = Partial<Pick<ServerSettings, "chatReplayTokens" | "chatReplayPriority">>;

/** Distinct turn counts per budget and priority, so a label shows which estimate it read. */
const TURNS: Record<ChatReplayPriority, Record<number, number>> = {
  chronological: { 2_000: 1, 5_000: 3, 10_000: 6, 20_000: 9 },
  user_first: { 2_000: 2, 5_000: 4, 10_000: 7, 20_000: 11 },
};

const preview: ThreadChatReplayPreview = {
  unsupported: null,
  eligibleMessages: 24,
  eligibleUserMessages: 12,
  inheritedMessages: 0,
  truncated: false,
  estimates: (["chronological", "user_first"] as const).flatMap((priority) =>
    CHAT_REPLAY_TOKEN_CHOICES.map((tokens) => ({
      tokens,
      priority,
      turns: TURNS[priority][tokens]!,
      messages: TURNS[priority][tokens]! * 2,
      userMessages: TURNS[priority][tokens]!,
    })),
  ),
};

/** Serves the thread, its replay estimates and a settings store that records each write. */
function setup(options?: Parameters<typeof installFakeEnvironment>[1]) {
  const thread = threadWithHistory("thread-replay", 3);
  const environment = installFakeEnvironment([thread], options);
  // The session's grants outlive a test in the app's registry; read this test's grants instead.
  appAtomRegistry.refresh(environmentSession.sessionStateAtom(ENVIRONMENT_ID));
  const writes: SettingsPatch[] = [];
  let stored: ServerSettings = DEFAULT_SERVER_SETTINGS;
  const estimates = answerRpc(WS_METHODS.threadChatReplayGet, () => Effect.succeed(preview));
  const save = answerRpc(WS_METHODS.serverUpdateSettings, (input: { patch: SettingsPatch }) =>
    Effect.sync(() => {
      writes.push(input.patch);
      stored = { ...stored, ...input.patch };
      setFakeServerSettings(input.patch);
      return stored;
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  return {
    thread,
    writes,
    [Symbol.dispose]: () => {
      save[Symbol.dispose]();
      estimates[Symbol.dispose]();
      environment[Symbol.dispose]();
    },
  };
}

async function renderThread(threadId: string) {
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  return render(<AppRoot router={router} />, { router: false });
}

async function openHandoff() {
  await page.getByRole("button", { name: /^Context:/ }).click();
  await page.getByRole("tab", { name: "Handoff" }).click();
  return page.getByRole("region", { name: "Chat replay after compaction" });
}

const budget = () => page.getByRole("combobox", { name: "Replay chat after compaction" });
const priority = () => page.getByRole("combobox", { name: "Replay priority" });

async function choose(select: ReturnType<typeof budget>, option: string) {
  await select.click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

it("writes each replay choice and shows the estimate for the chosen budget and priority", async () => {
  using fixture = setup();
  await using _app = await renderThread(fixture.thread.id);
  await expect.element(page.getByText(`Answer 2 for ${fixture.thread.id}.`)).toBeVisible();

  await openHandoff();
  await expect.element(budget()).toHaveTextContent("Off");
  await expect.element(priority()).toBeDisabled();

  await budget().click();
  for (const tokens of CHAT_REPLAY_TOKEN_CHOICES) {
    const turns = TURNS.chronological[tokens]!;
    await expect
      .element(
        page.getByRole("option", {
          name: `${tokens / 1_000}k tokens · about ${turns} ${turns === 1 ? "turn" : "turns"}`,
          exact: true,
        }),
      )
      .toBeVisible();
  }
  await page.getByRole("option", { name: "5k tokens · about 3 turns", exact: true }).click();
  await vi.waitFor(() => expect(fixture.writes).toEqual([{ chatReplayTokens: 5_000 }]));
  await expect.element(budget()).toHaveTextContent("5k tokens · about 3 turns");
  await expect.element(priority()).toBeEnabled();

  await choose(priority(), "Your messages first (experiment)");
  await vi.waitFor(() =>
    expect(fixture.writes.at(-1)).toEqual({ chatReplayPriority: "user_first" }),
  );
  await expect.element(priority()).toHaveTextContent("Your messages first (experiment)");
  await expect.element(budget()).toHaveTextContent("5k tokens · about 4 turns");

  await choose(budget(), "20k tokens · about 11 turns");
  await vi.waitFor(() => expect(fixture.writes.at(-1)).toEqual({ chatReplayTokens: 20_000 }));
  await expect.element(budget()).toHaveTextContent("20k tokens · about 11 turns");

  // Reopening reads the saved settings back from the server's config.
  await userEvent.keyboard("{Escape}");
  await expect.element(budget()).not.toBeInTheDocument();
  await openHandoff();
  await expect.element(budget()).toHaveTextContent("20k tokens · about 11 turns");
  await expect.element(priority()).toHaveTextContent("Your messages first (experiment)");

  await choose(priority(), "Chronological");
  await vi.waitFor(() =>
    expect(fixture.writes.at(-1)).toEqual({ chatReplayPriority: "chronological" }),
  );
  await expect.element(budget()).toHaveTextContent("20k tokens · about 9 turns");

  await choose(budget(), "Off");
  await vi.waitFor(() => expect(fixture.writes.at(-1)).toEqual({ chatReplayTokens: null }));
  await expect.element(budget()).toHaveTextContent("Off");
  await expect.element(priority()).toBeDisabled();
  expect(fixture.writes).toHaveLength(5);
});

it("shows estimates but disables both menus on a connection without the settings grant", async () => {
  using fixture = setup({ scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope] });
  setFakeServerSettings({ chatReplayTokens: 10_000, chatReplayPriority: "user_first" });
  await using _app = await renderThread(fixture.thread.id);
  await expect.element(page.getByText(`Answer 2 for ${fixture.thread.id}.`)).toBeVisible();

  const section = await openHandoff();
  await expect.element(section.getByText("This connection cannot change settings.")).toBeVisible();
  await expect.element(budget()).toHaveTextContent("10k tokens · about 7 turns");
  await expect.element(budget()).toBeDisabled();
  await expect.element(priority()).toBeDisabled();
  expect(fixture.writes).toEqual([]);
});
