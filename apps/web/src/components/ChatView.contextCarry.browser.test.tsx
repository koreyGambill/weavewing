import { createMemoryHistory } from "@tanstack/react-router";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  rejectPendingCommand,
  runningRun,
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

const CODEX = ProviderInstanceId.make("codex");
const CODEX_DRIVER = ProviderDriverKind.make("codex");

/** A finished Codex thread whose provider thread lets it switch providers through a handoff. */
function codexThread(name: string) {
  const thread = threadWithHistory(name, 1);
  const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  const providerThread: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make(`provider-${name}`),
    driver: CODEX_DRIVER,
    providerInstanceId: CODEX,
    providerSessionId: null,
    appThreadId: thread.id,
    ownerNodeId: null,
    nativeThreadRef: { driver: CODEX_DRIVER, nativeId: `native-${name}`, strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: null,
    nativeMetadata: null,
    goal: null,
    createdAt: at,
    updatedAt: at,
  };
  return { ...thread, providerThreads: [providerThread] };
}

async function renderThread(threadId: string) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
  );
  await router.load();
  const app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  return { app, router };
}

async function pickClaude() {
  await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
  // The picker lists only the active provider's models until you search.
  await userEvent.type(page.getByPlaceholder("Search models..."), "Opus");
  await page.getByRole("option", { name: /Opus 4\.6/ }).click();
  // Picking a model leaves the composer's settings menu open.
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText("Context handoff pending")).toBeVisible();
}

async function send(text: string) {
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.type(editor, text);
  await userEvent.keyboard("{Enter}");
}

const sentCarries = () =>
  dispatchedCommands().flatMap((command) =>
    command.type === "message.dispatch"
      ? [{ text: command.text, contextCarry: command.contextCarry }]
      : [],
  );

const carryControl = (label: string) =>
  page.getByRole("button", { name: `Context to hand off: ${label}`, exact: true });

it("offers the carry on a switching pick, sends the chosen one, and sends whole explicitly by default", async () => {
  const plain = codexThread("thread-carry-default");
  const chosen = codexThread("thread-carry-chosen");
  using _environment = installFakeEnvironment([plain, chosen], {
    acceptCommands: true,
    contextCarry: true,
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
  });
  const { app, router } = await renderThread(plain.id);
  await using _app = app;
  await expect.element(page.getByText("Answer 0 for thread-carry-default.")).toBeVisible();
  await expect.element(carryControl("Whole conversation")).not.toBeInTheDocument();

  await pickClaude();
  await expect.element(carryControl("Whole conversation")).toBeVisible();
  await send("whole by default");
  await vi.waitFor(() =>
    expect(sentCarries()).toContainEqual({
      text: "whole by default",
      contextCarry: { mode: "whole" },
    }),
  );

  await router.navigate({ href: `/${ENVIRONMENT_ID}/${chosen.id}` });
  await expect.element(page.getByText("Answer 0 for thread-carry-chosen.")).toBeVisible();
  await pickClaude();
  const control = carryControl("Whole conversation");
  await control.click();
  await expect.element(page.getByRole("menuitemradio", { name: /^Messages first/ })).toBeVisible();
  // Summary waits for the server to say it can write one.
  await expect
    .element(page.getByRole("menuitemradio", { name: /^Summary/ }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect
    .element(page.getByRole("menuitemradio", { name: /^Messages first/ }))
    .not.toBeInTheDocument();
  await expect.element(control).toHaveFocus();

  await userEvent.keyboard("{Enter}");
  await page.getByRole("menuitem", { name: /^Recent/ }).click();
  await page.getByRole("menuitemradio", { name: "Last 64k tokens" }).click();
  await expect.element(carryControl("Last 64k tokens")).toBeVisible();
  await send("only the recent part");
  await vi.waitFor(() =>
    expect(sentCarries()).toContainEqual({
      text: "only the recent part",
      contextCarry: { mode: "recent", tokens: 64_000 },
    }),
  );
  // A sent choice is spent; the next switch starts from the whole conversation again.
  await expect.element(carryControl("Whole conversation")).toBeVisible();
});

it("keeps a whole send the server refused in the composer, with the choice to make again", async () => {
  const thread = codexThread("thread-carry-refused");
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    contextCarry: true,
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
    holdCommand: (command) => command.type === "message.dispatch",
  });
  const { app } = await renderThread(thread.id);
  await using _app = app;
  await expect.element(page.getByText("Answer 0 for thread-carry-refused.")).toBeVisible();
  await pickClaude();
  await send("Carry all of it");
  await vi.waitFor(() =>
    expect(sentCarries()).toContainEqual({
      text: "Carry all of it",
      contextCarry: { mode: "whole" },
    }),
  );
  const refusal =
    "The whole conversation (~212k tokens) doesn't fit this model's ~150k of room. Choose Messages first or Recent, then send again.";
  await rejectPendingCommand(refusal);
  await expect.element(page.getByText(refusal)).toBeVisible();
  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("Carry all of it");
  await carryControl("Whole conversation").click();
  await page.getByRole("menuitemradio", { name: /^Messages first/ }).click();
  await expect.element(carryControl("Messages first")).toBeVisible();
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(sentCarries().at(-1)).toEqual({
      text: "Carry all of it",
      contextCarry: { mode: "messages" },
    }),
  );
});

it("says a send for another provider queues until the running turn ends", async () => {
  const idle = codexThread("thread-carry-running");
  // Picking a model saves it on the thread, so a Claude pick with a Codex run still active.
  const thread = {
    ...idle,
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-4-6",
    },
    runs: [...idle.runs, runningRun(idle.id, "thread-carry-running-active", 2, "active-user")],
  };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    contextCarry: true,
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
  });
  const { app } = await renderThread(thread.id);
  await using _app = app;
  await expect.element(page.getByText("Message for Claude, sent when this run ends")).toBeVisible();
  await userEvent.type(page.getByTestId("composer-editor"), "After this run");
  await expect.element(page.getByRole("button", { name: "Queue message" })).toBeVisible();
});

it("leaves the carry choice out when the server cannot honor it", async () => {
  const thread = codexThread("thread-carry-unsupported");
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
  });
  const { app } = await renderThread(thread.id);
  await using _app = app;
  await expect.element(page.getByText("Answer 0 for thread-carry-unsupported.")).toBeVisible();
  await pickClaude();
  await expect.element(carryControl("Whole conversation")).not.toBeInTheDocument();
});
