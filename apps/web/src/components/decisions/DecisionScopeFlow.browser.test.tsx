import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  WS_METHODS,
  type Decision,
  DecisionError,
  type DecisionOverview,
  type DecisionRescopeInput,
  type DecisionScope,
  type DecisionScopeOption,
  ProjectId,
  type ThreadId,
  type ThreadRecordAddRequest,
  type ThreadRecordEntry,
  ThreadRecordError,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { AppRoot } from "../../AppRoot";
import "../../index.css";
import "../ChatView";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { getRouter } from "../../router";
import { openPendingDecisions } from "./decisionReveal";
import { useToolSidebarStore } from "../../toolSidebarStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";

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

const project: DecisionScope = {
  kind: "project",
  projectId: ProjectId.make("project-checkout"),
  label: "Checkout",
};
const REACH = { thread: 0, project: 1, everywhere: 2 } as const;
const widens = (from: DecisionScope, to: DecisionScope) => REACH[to.kind] > REACH[from.kind];

/**
 * A decisions server for one thread that keeps its own reach counts and refuses a wider scope
 * unless the request carries the count it has now, as the real service does.
 */
function decisionServer(threadId: ThreadId) {
  const counts: Record<DecisionScope["kind"], number> = { thread: 1, project: 6, everywhere: 20 };
  let decisions: Decision[] = [];
  let next = 30;
  let entries: ThreadRecordEntry[] = [];
  const sent: Array<ThreadRecordAddRequest | DecisionRescopeInput> = [];
  let hold: Promise<void> | null = null;
  const scopes = (): DecisionScopeOption[] => [
    { scope: { kind: "thread" }, threadCount: counts.thread },
    { scope: project, threadCount: counts.project },
    { scope: { kind: "everywhere" }, threadCount: counts.everywhere },
  ];
  const record = (scope: DecisionScope, fields: Partial<Decision> = {}): Decision => ({
    id: `D-${next++}`,
    text: "Run the slow suite before merging.",
    scope,
    expiry: { kind: "replaced" },
    source: { threadId },
    state: "confirmed",
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    ...fields,
  });
  const reachHolds = (
    from: DecisionScope,
    to: DecisionScope,
    widening: { readonly threadCount: number } | undefined,
  ) => !widens(from, to) || widening?.threadCount === counts[to.kind];
  const overview = (): DecisionOverview => ({
    inForce: decisions.filter(({ state }) => state === "confirmed"),
    awaiting: [],
    scopes: scopes(),
    sources: [],
    newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: [] },
    record: { inForce: entries, proposed: [] },
  });
  const answers = [
    answerRpc(WS_METHODS.decisionsOverview, () => Effect.sync(overview)),
    answerRpc(WS_METHODS.decisionsList, () =>
      Effect.sync(() => ({ decisions, scopes: scopes(), replaced: [] })),
    ),
    answerRpc(WS_METHODS.decisionsHistory, () =>
      Effect.sync(() => ({ decisions: [...decisions].reverse(), sources: [], next: null })),
    ),
    answerRpc(WS_METHODS.threadRecordAdd, (input: ThreadRecordAddRequest) =>
      Effect.gen(function* () {
        sent.push(input);
        const held = hold;
        if (held) yield* Effect.promise(() => held);
        const scope = input.scope ?? { kind: "thread" };
        if (!reachHolds({ kind: "thread" }, scope, input.widening))
          return yield* new ThreadRecordError({ code: "widen" });
        const added: ThreadRecordEntry = {
          ...input.entry,
          id: input.id ?? `00000000-0000-4000-8000-${String(entries.length + 1).padStart(12, "0")}`,
          threadId,
          revision: 1,
          position: entries.length + 1,
          author: "user",
          writtenAt: "2026-12-13T00:00:00.000Z",
          state: "active",
          ...(input.scope === undefined ? {} : { scope: input.scope }),
        };
        entries = [...entries, added];
        return added;
      }),
    ),
    answerRpc(WS_METHODS.decisionsRescope, (input: DecisionRescopeInput) =>
      Effect.gen(function* () {
        sent.push(input);
        if (!reachHolds(input.from, input.scope, input.widening))
          return yield* new DecisionError({ code: "widen" });
        const moved = record(input.scope, { replaces: input.id });
        decisions = [
          ...decisions.map((decision) =>
            decision.id === input.id
              ? { ...decision, state: "replaced" as const, replacedBy: moved.id }
              : decision,
          ),
          moved,
        ];
        return moved;
      }),
    ),
  ];
  return {
    counts,
    sent,
    seed: (scope: DecisionScope) => {
      decisions = [...decisions, record(scope)];
      return decisions.at(-1)!;
    },
    holdAuthor: () => {
      let release = () => {};
      hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    [Symbol.dispose]: () => {
      for (const answer of answers) answer[Symbol.dispose]();
    },
  };
}

async function mountDecisions(name: string) {
  const thread = threadWithHistory(name, 1);
  await using stack = new AsyncDisposableStack();
  const server = stack.use(decisionServer(thread.id));
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(1280, 800);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  stack.use(installFakeEnvironment([thread]));
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot supplies its router.
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const open = () => act(() => openPendingDecisions(threadRef));
  return { stack: stack.move(), screen, server, open };
}

const panel = () => page.getByRole("complementary", { name: "Side panel" });
const addForm = () => panel().getByRole("region", { name: "Add override" });
const widenAlert = (text: string) => addForm().getByRole("alert").getByText(text, { exact: false });

async function startAdding() {
  // The panel's actions fold into a menu when it is narrow.
  const direct = panel().getByRole("button", { name: "Add override", exact: true });
  if (direct.query()) await direct.click();
  else {
    await panel().getByRole("button", { name: "Overrides actions" }).click();
    await page.getByRole("menuitem", { name: "Add override" }).click();
  }
  await addForm().getByRole("textbox", { name: "Override" }).fill("Run the slow suite.");
  await addForm().getByRole("textbox", { name: "Covers" }).fill("Merges");
}

const addedRow = () =>
  panel().getByRole("listitem", { name: "Override Run the slow suite., in force" });

async function pick(within: ReturnType<typeof panel>, scope: RegExp) {
  await within.getByRole("combobox", { name: "Applies to" }).click();
  await page.getByRole("option", { name: scope }).click();
}

it("asks for project reach when stepping down from Everywhere without accepting Project first", async () => {
  const { stack, server, open } = await mountDecisions("scope-step-down");
  await using _app = stack;
  await open();
  await startAdding();
  await pick(addForm(), /^Everywhere/);
  await addForm().getByRole("button", { name: "Widen to Everywhere" }).click();
  await pick(addForm(), /^Project Checkout/);
  await expect.element(widenAlert("5 more threads")).toBeVisible();
  await addForm().getByRole("button", { name: "Widen to Project Checkout" }).click();
  await addForm().getByRole("button", { name: "Add override" }).click();
  expect(server.sent).toEqual([
    expect.objectContaining({ scope: project, widening: { threadCount: 6 } }),
  ]);
});

it("widens thread to project to everywhere and back to project, sending the reach accepted for project", async () => {
  const { stack, server, open } = await mountDecisions("scope-steps");
  await using _app = stack;
  await open();
  await startAdding();

  await pick(addForm(), /^Project Checkout/);
  await expect.element(widenAlert("5 more threads")).toBeVisible();
  await addForm().getByRole("button", { name: "Widen to Project Checkout" }).click();
  await pick(addForm(), /^Everywhere/);
  await expect.element(widenAlert("14 more threads")).toBeVisible();
  await addForm().getByRole("button", { name: "Widen to Everywhere" }).click();
  // Back to a scope already accepted at its current reach: nothing more to confirm.
  await pick(addForm(), /^Project Checkout/);
  await expect.element(addForm().getByRole("alert")).not.toBeInTheDocument();
  await addForm().getByRole("button", { name: "Add override" }).click();

  expect(server.sent).toEqual([
    expect.objectContaining({ scope: project, widening: { threadCount: 6 } }),
  ]);
  await expect.element(addedRow()).toBeVisible();
});

it("asks again when everywhere's reach grows, and Keep falls back to the project already accepted", async () => {
  const { stack, server, open } = await mountDecisions("scope-grows");
  await using _app = stack;
  await open();
  await startAdding();

  await pick(addForm(), /^Project Checkout/);
  await addForm().getByRole("button", { name: "Widen to Project Checkout" }).click();
  await pick(addForm(), /^Everywhere/);
  await addForm().getByRole("button", { name: "Widen to Everywhere" }).click();

  // Five threads are created elsewhere; the panel's next overview read shows the new reach.
  server.counts.everywhere = 25;
  await expect.element(widenAlert("19 more threads"), { timeout: 12_000 }).toBeVisible();
  await expect.element(addForm().getByRole("button", { name: "Add override" })).toBeDisabled();
  await addForm().getByRole("button", { name: "Keep Project Checkout" }).click();
  await addForm().getByRole("button", { name: "Add override" }).click();

  expect(server.sent).toEqual([
    expect.objectContaining({ scope: project, widening: { threadCount: 6 } }),
  ]);
});

it("re-reads the reach after the server refuses it, and sends the count the user accepts next", async () => {
  const { stack, server, open } = await mountDecisions("scope-refused");
  await using _app = stack;
  await open();
  await startAdding();

  await pick(addForm(), /^Project Checkout/);
  await addForm().getByRole("button", { name: "Widen to Project Checkout" }).click();
  // A thread joins the project before the user adds the decision, unseen by this panel.
  server.counts.project = 7;
  await addForm().getByRole("button", { name: "Add override" }).click();

  await expect.element(widenAlert("6 more threads")).toBeVisible();
  await addForm().getByRole("button", { name: "Widen to Project Checkout" }).click();
  await addForm().getByRole("button", { name: "Add override" }).click();

  expect(server.sent.map((input) => "widening" in input && input.widening)).toEqual([
    { threadCount: 6 },
    { threadCount: 7 },
  ]);
  await expect.element(addedRow()).toBeVisible();
});

it("moves a decision thread to everywhere, back to thread with its loss counted, then to project", async () => {
  const { stack, server, open } = await mountDecisions("scope-rescope");
  await using _app = stack;
  server.seed({ kind: "thread" });
  await open();

  const change = (id: string) =>
    panel()
      .getByRole("listitem", { name: `${id}, in force` })
      .getByRole("button", { name: "Change scope" });
  const form = (id: string) => panel().getByRole("group", { name: `Change the scope of ${id}` });

  // A pending wider scope does not outlive Cancel.
  await change("D-30").click();
  await pick(form("D-30"), /^Everywhere/);
  await form("D-30").getByRole("button", { name: "Cancel" }).click();
  await change("D-30").click();
  await expect.element(form("D-30").getByRole("alert")).not.toBeInTheDocument();

  await pick(form("D-30"), /^Everywhere/);
  await expect
    .element(form("D-30").getByRole("alert").getByText("19 more threads", { exact: false }))
    .toBeVisible();
  await form("D-30").getByRole("button", { name: "Widen to Everywhere" }).click();
  await form("D-30").getByRole("button", { name: "Change scope" }).click();

  await change("D-31").click();
  await pick(form("D-31"), /^This thread/);
  await expect
    .element(form("D-31").getByText("19 threads stop receiving it from their next turn."))
    .toBeVisible();
  await form("D-31").getByRole("button", { name: "Change scope" }).click();

  await change("D-32").click();
  await pick(form("D-32"), /^Project Checkout/);
  await form("D-32").getByRole("button", { name: "Widen to Project Checkout" }).click();
  await form("D-32").getByRole("button", { name: "Change scope" }).click();

  expect(server.sent).toEqual([
    {
      id: "D-30",
      from: { kind: "thread" },
      scope: { kind: "everywhere" },
      widening: { threadCount: 20 },
    },
    { id: "D-31", from: { kind: "everywhere" }, scope: { kind: "thread" } },
    { id: "D-32", from: { kind: "thread" }, scope: project, widening: { threadCount: 6 } },
  ]);
  await expect.element(panel().getByRole("listitem", { name: "D-33, in force" })).toBeVisible();
});

it("settles an Add the panel was closed on, and reopens without the form", async () => {
  const { stack, server, open } = await mountDecisions("scope-closed");
  await using _app = stack;
  const release = server.holdAuthor();
  await open();
  await startAdding();
  await addForm().getByRole("button", { name: "Add override" }).click();

  await page.getByRole("button", { name: "Close side panel" }).click();
  await expect.element(panel()).not.toBeInTheDocument();
  release();

  await open();
  await expect.element(addedRow()).toBeVisible();
  await expect.element(addForm()).not.toBeInTheDocument();
});
