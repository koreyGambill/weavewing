import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  type Decision,
  DecisionError,
  type DecisionHistoryPage,
  type DecisionList,
  type DecisionOverview,
  type EnvironmentId,
  ProjectId,
  ThreadId,
  type ThreadRecordAppliedEntry,
  ThreadRecordError,
} from "@weave/contracts";
import { StrictMode, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { ContextView } from "../../views/ContextView";
import { useSideToolPreferences } from "../SideToolFrame";
import type { ContextTab } from "../ToolSidebar.logic";
import { toastManager } from "../ui/toast";
import { clearDecisionFocusRequest, openDecisionInPanel } from "./decisionReveal";
import { DecisionsView } from "./DecisionsView";
import { turnAgeKey } from "../../state/userTurnAges.logic";

/** A fake environment: the overview and history it serves, and the commands it was sent. */
const server = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    overview: null as DecisionOverview | null,
    overviewAt: 0,
    overviewError: null as string | null,
    list: null as DecisionList | null,
    history: new Map<number, DecisionHistoryPage>(),
    /** Pages whose request has not answered yet, by their `before` (0 for the newest). */
    historyPending: new Set<number>(),
    /** Every History query the view opened, as "live:<before>" or "page:<before>". */
    historyQueries: new Set<string>(),
    /** History queries mounted now that refresh on their own. */
    livePolls: 0,
    canWrite: true,
    failure: null as string | Error | null,
    results: {} as Record<string, unknown>,
    sent: [] as Array<{ readonly command: string; readonly input: unknown }>,
    refreshes: 0,
    version: 0,
    listeners,
    notify() {
      this.version += 1;
      for (const listener of listeners) listener();
    },
  };
});

vi.mock(import("../../state/query"), async (original) => {
  const { useEffect, useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    server.listeners.add(listener);
    return () => {
      server.listeners.delete(listener);
    };
  };
  type Query =
    | { readonly kind: "overview" }
    | { readonly kind: "list" }
    | { readonly kind: "history"; readonly live: boolean; readonly before: number };
  return {
    ...(await original()),
    useEnvironmentQuery: ((query: Query | null) => {
      useSyncExternalStore(subscribe, () => server.version);
      const live = query?.kind === "history" && query.live;
      useEffect(() => {
        if (!live) return;
        server.livePolls += 1;
        return () => {
          server.livePolls -= 1;
        };
      }, [live]);
      if (query?.kind === "history")
        server.historyQueries.add(`${query.live ? "live" : "page"}:${query.before}`);
      if (query?.kind === "list")
        return { data: server.list, dataUpdatedAt: 0, error: null, refresh: () => {} };
      if (query?.kind === "overview")
        return {
          data: server.overview,
          dataUpdatedAt: server.overviewAt,
          error: server.overviewError,
          refresh: () => {
            server.refreshes += 1;
          },
        };
      // Queries this fake does not serve, such as agents' override changes, stay unloaded.
      if (query?.kind !== "history")
        return { data: null, dataUpdatedAt: 0, error: null, refresh: () => {} };
      return {
        data: !server.historyPending.has(query.before)
          ? server.history.get(query.before)
          : undefined,
        dataUpdatedAt: 0,
        error: null,
        refresh: () => {},
      };
    }) as never,
  };
});
// Turn ages as the server would answer them, by `turnAgeKey`; empty unless a test sets some.
const turnAges = vi.hoisted(() => ({ ages: new Map<string, number>() }));
vi.mock(import("../../state/userTurnAges"), () => ({ useUserTurnAges: () => turnAges.ages }));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-atom-command"), async () => {
  const { Cause } = await import("effect");
  return {
    useAtomCommand: ((command: { readonly label: string }) =>
      async ({ input }: { input: unknown }) => {
        server.sent.push({ command: command.label, input });
        return server.failure === null
          ? { _tag: "Success", value: server.results[command.label] }
          : {
              _tag: "Failure",
              cause: Cause.fail(
                typeof server.failure === "string" ? new Error(server.failure) : server.failure,
              ),
            };
      }) as never,
  };
});
// Context's other tabs stand in for themselves, so a test can hold Overrides in a hidden tab.
vi.mock(import("../ThreadToolViews"), () => ({
  ThreadSummary: (() => null) as never,
  ThreadDetailsSlot: (() => null) as never,
  ThreadInspect: (() => null) as never,
}));
vi.mock(import("../reviews/ThreadBriefEditor"), () => ({
  ThreadBriefEditor: (() => <textarea aria-label="Thread brief" />) as never,
}));
vi.mock(import("../threadRecord/threadRecordState"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    threadRecordAdd: {
      label: "add",
      permissionAtom: () => Atom.make(server.canWrite),
    } as never,
  };
});
vi.mock(import("./decisionState"), async () => {
  const { Atom } = await import("effect/reactivity");
  const command = (label: string) => ({
    label,
    permissionAtom: () => Atom.make(server.canWrite),
  });
  return {
    decisionsList: (() => ({ kind: "list" })) as never,
    decisionsConfirm: command("confirm") as never,
    decisionsCorrect: command("correct") as never,
    decisionsDiscard: command("discard") as never,
    decisionsWithdraw: command("withdraw") as never,
    decisionsRestore: command("restore") as never,
    decisionsRescope: command("rescope") as never,
    decisionsOverview: (() => ({ kind: "overview" })) as never,
    decisionsHistory: (({ input }: { input: { before?: number } }) => ({
      kind: "history",
      live: true,
      before: input.before ?? 0,
    })) as never,
    decisionsHistoryPage: (({ input }: { input: { before?: number } }) => ({
      kind: "history",
      live: false,
      before: input.before ?? 0,
    })) as never,
  };
});

const threadId = ThreadId.make("thread-here");
const archivedThread = ThreadId.make("thread-archived");
const threadRef = scopeThreadRef("env-1" as EnvironmentId, threadId);
const project = {
  kind: "project" as const,
  projectId: ProjectId.make("project-1"),
  label: "Checkout service",
};
const decision = (fields: Partial<Decision> & Pick<Decision, "id" | "text">): Decision => ({
  scope: { kind: "thread" },
  expiry: { kind: "replaced" },
  source: { threadId },
  state: "confirmed",
  createdAt: "2026-12-09T12:00:00.000Z",
  updatedAt: "2026-12-09T12:00:00.000Z",
  ...fields,
});

const d23 = decision({ id: "D-23", text: "Keep the old retry path behind a flag." });
const d12 = decision({
  id: "D-12",
  text: "Integration tests call the payment provider's sandbox, never the live API.",
  scope: project,
  source: { threadId: archivedThread, questionId: "Q2" },
  condition: "Unless I say a release needs a live smoke test.",
  createdAt: "2026-12-01T09:31:00.000Z",
});
const d12Withdrawn: Decision = {
  ...d12,
  state: "withdrawn",
  updatedAt: "2026-12-10T10:01:00.000Z",
};
const d12Restored: Decision = { ...d12, updatedAt: "2026-12-10T10:02:00.000Z" };
const d22 = decision({
  id: "D-22",
  text: "Skip the flaky refund test on CI.",
  state: "withdrawn",
  createdAt: "2026-12-08T17:02:00.000Z",
});
const d24 = decision({ id: "D-24", text: "Ship behind a dark launch.", state: "awaiting" });
const archivedSource = {
  threadId: archivedThread,
  title: "Refund webhook cleanup",
  archived: true,
};

const fullOverview = (fields: Partial<DecisionOverview> = {}): DecisionOverview => ({
  inForce: [d12, d23],
  awaiting: ["D-24"],
  scopes: [
    { scope: { kind: "thread" }, threadCount: 1 },
    { scope: project, threadCount: 7 },
    { scope: { kind: "everywhere" }, threadCount: 23 },
  ],
  sources: [archivedSource],
  newThread: {
    text: "<weave_decisions>\n- D-12 (applies to this project, until replaced): Integration tests call the sandbox.\n</weave_decisions>",
    bytes: 715,
    maxBytes: 2_000,
    estimatedTokens: 179,
    shown: ["D-12"],
  },
  ...fields,
});

const emptyOverview = (): DecisionOverview =>
  fullOverview({
    inForce: [],
    awaiting: [],
    sources: [],
    newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: [] },
  });

function setup(overview: DecisionOverview | null, canWrite = true) {
  server.overview = overview;
  server.overviewAt = overview ? BEFORE_ANY_CHANGE : 0;
  server.overviewError = null;
  server.list = null;
  server.history = new Map([
    [0, { decisions: [d24, d23, d22, d12], sources: [archivedSource], next: null }],
  ]);
  server.canWrite = canWrite;
  server.failure = null;
  server.results = { withdraw: d12Withdrawn, restore: d12Restored };
  server.sent = [];
  server.refreshes = 0;
  server.historyPending = new Set();
  server.historyQueries = new Set();
}

/** When an overview was fetched, against the moment the view recorded a Withdraw or Undo. */
const BEFORE_ANY_CHANGE = 1;
const AFTER_EVERY_CHANGE = Number.MAX_SAFE_INTEGER;

/** The environment answers a refresh with `overview`, fetched at `fetchedAt`. */
function deliver(overview: DecisionOverview, fetchedAt = AFTER_EVERY_CHANGE) {
  server.overview = overview;
  server.overviewAt = fetchedAt;
  server.notify();
}

function showUtc() {
  useSideToolPreferences.setState({ utc: true });
  return { [Symbol.dispose]: () => useSideToolPreferences.setState({ utc: false }) };
}

const view = (width = "w-[640px]") => (
  <div className={width}>
    <DecisionsView threadRef={threadRef} takesReveals />
  </div>
);

const projectGroup = () => page.getByRole("region", { name: "Project Checkout service" });
const row = (name: string) => page.getByRole("listitem", { name });
const permanentHeading = (count: number) =>
  page
    .getByRole("region", { name: "Permanent guidance" })
    .getByRole("heading", { level: 3, name: `Permanent guidance ${count} no end date` });

async function withdrawD12() {
  await projectGroup().getByRole("button", { name: "Withdraw" }).click();
  await expect.element(row("D-12, withdrawn")).toBeVisible();
}

it("keeps Add override whole in the strip at every panel width", async () => {
  setup(fullOverview());
  await using screen = await render(view("w-[400px]"));
  const strip = page.getByRole("group", { name: "Overrides controls" });
  await expect.element(strip).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Add instruction", exact: true }))
    .not.toBeInTheDocument();
  for (let width = 400; width <= 760; width += 20) {
    (screen.container.firstElementChild as HTMLElement).style.width = `${width}px`;
    await vi.waitFor(() => {
      const bounds = strip.element().getBoundingClientRect();
      const button = page.getByRole("button", { name: "Add override", exact: true }).query();
      if (button === null || button.getBoundingClientRect().width === 0) return;
      expect(
        button.getBoundingClientRect().right,
        `Add override at ${width}px`,
      ).toBeLessThanOrEqual(bounds.right);
    });
  }
});

it("keeps permanent guidance below Overrides, grouped by reach, naming where it came from", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  const overrides = page.getByRole("region", { name: "Overrides" });
  await expect
    .element(overrides.getByText("No overrides apply to this thread.", { exact: false }))
    .toBeVisible();
  const permanent = page.getByRole("region", { name: "Permanent guidance" });
  expect(
    overrides.element().compareDocumentPosition(permanent.element()) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  const thread = permanent.getByRole("region", { name: "This thread" });
  await expect.element(thread.getByText("only here")).toBeVisible();
  await expect.element(thread.getByText("Keep the old retry path behind a flag.")).toBeVisible();
  await expect.element(projectGroup().getByText("reaches 7 threads")).toBeVisible();
  await expect
    .element(projectGroup().getByText("From your answer to Q2 in", { exact: false }))
    .toBeVisible();
  await expect
    .element(projectGroup().getByRole("link", { name: "Refund webhook cleanup" }))
    .toBeVisible();
  await expect.element(projectGroup().getByText("(archived)", { exact: false })).toBeVisible();
  await expect.element(permanentHeading(2)).toBeVisible();
  await expect
    .element(permanent.getByText("then withdraw it here", { exact: false }))
    .toBeVisible();
  await expect.element(projectGroup().getByRole("button", { name: "Withdraw" })).toBeVisible();
  await expect.element(page.getByRole("tab", { name: "In force 2" })).toBeVisible();
});

const d30 = decision({
  id: "D-30",
  text: "Skip the slow visual suite until the CI runner is replaced.",
  scope: project,
  expiry: { kind: "date", at: "2026-12-19T07:00:00.000Z" },
});
const d30Ended: Decision = { ...d30, state: "withdrawn", updatedAt: "2026-12-10T10:01:00.000Z" };

it("leads with overrides, each with its scope and end, and ends one early with Undo", async () => {
  setup(fullOverview({ inForce: [d30, d12, d23] }));
  server.results = { withdraw: d30Ended, restore: d30 };
  using _utc = showUtc();
  await using _screen = await render(view());

  const overrides = page.getByRole("region", { name: "Overrides" });
  await expect.element(overrides.getByText("1 override applies", { exact: false })).toBeVisible();
  await expect.element(page.getByRole("tab", { name: "In force 3" })).toBeVisible();
  const group = overrides.getByRole("region", { name: "Project Checkout service" });
  await expect.element(group.getByText("reaches 7 threads")).toBeVisible();
  const live = group.getByRole("listitem", { name: "D-30, in force" });
  await expect.element(live.getByText("Until 19 Dec")).toBeVisible();
  await expect.element(live.getByRole("button", { name: "Withdraw" })).not.toBeInTheDocument();
  await expect.element(permanentHeading(2)).toBeVisible();

  await live.getByRole("button", { name: "End now" }).click();
  expect(server.sent).toEqual([{ command: "withdraw", input: { id: "D-30" } }]);
  const ended = row("D-30, ended");
  await expect.element(ended.getByText("Ended", { exact: true })).toBeVisible();
  await ended.getByRole("button", { name: "Expand D-30" }).click();
  await expect
    .element(ended.getByText("Ended just now. The 7 threads it reached", { exact: false }))
    .toBeVisible();
  await ended.getByRole("button", { name: "Undo" }).click();
  expect(server.sent.at(-1)).toEqual({ command: "restore", input: { id: "D-30" } });
  await expect.element(row("D-30, in force")).toBeVisible();
});

it("strips invisible characters from a source thread's title and truncates it at 280px", async () => {
  const override = String.fromCodePoint(0x202e);
  const tail = "and a very long tail ".repeat(8).trim();
  const title = `Refund${override} webhook cleanup ${tail}`;
  setup(fullOverview({ sources: [{ ...archivedSource, title }] }));
  await using _screen = await render(view("w-[280px]"));

  const link = projectGroup().getByRole("link");
  await expect.element(link).toBeVisible();
  expect(link.element().textContent).toBe(`Refund webhook cleanup ${tail}`);
  const item = row("D-12, in force").element();
  expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth);
  const label = link.element().querySelector("span")!;
  expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
});

it("withdraws in one click, collapses the row to one line with Undo, expands it, and undoes", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  await withdrawD12();
  expect(server.sent).toEqual([{ command: "withdraw", input: { id: "D-12" } }]);
  expect(server.refreshes).toBe(1);
  const withdrawn = row("D-12, withdrawn");
  await expect.element(withdrawn.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect
    .element(withdrawn.getByText("Withdrawn just now", { exact: false }))
    .not.toBeInTheDocument();
  await expect.element(permanentHeading(1)).toBeVisible();

  await withdrawn.getByRole("button", { name: "Expand D-12" }).click();
  await expect
    .element(
      withdrawn.getByText("The 7 threads it reached drop it from their next turn.", {
        exact: false,
      }),
    )
    .toBeVisible();
  await expect
    .element(
      withdrawn.getByText("Unless I say a release needs a live smoke test.", { exact: false }),
    )
    .toBeVisible();
  await expect
    .element(withdrawn.getByRole("link", { name: "Refund webhook cleanup" }))
    .toBeVisible();
  await withdrawn.getByRole("button", { name: "Collapse D-12" }).click();

  await withdrawn.getByRole("button", { name: "Undo" }).click();
  expect(server.sent.at(-1)).toEqual({ command: "restore", input: { id: "D-12" } });
  expect(server.refreshes).toBe(2);
  await expect.element(row("D-12, in force")).toBeVisible();
  await expect.element(projectGroup().getByRole("button", { name: "Withdraw" })).toBeEnabled();
});

it("keeps a withdrawn row in place when the refetch no longer lists it", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  await withdrawD12();
  deliver(fullOverview({ inForce: [d23], sources: [] }));
  await expect.element(row("D-12, withdrawn")).toBeVisible();
  await expect.element(permanentHeading(1)).toBeVisible();
  await row("D-12, withdrawn").getByRole("button", { name: "Expand D-12" }).click();
  await expect
    .element(row("D-12, withdrawn").getByRole("link", { name: "Refund webhook cleanup" }))
    .toBeVisible();
});

it("shows a row as in force again when it was put back elsewhere after Withdraw", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  await withdrawD12();
  deliver(fullOverview({ inForce: [{ ...d12, updatedAt: "2026-12-10T10:05:00.000Z" }, d23] }));
  await expect.element(row("D-12, in force")).toBeVisible();
  await expect.element(row("D-12, withdrawn")).not.toBeInTheDocument();
  await expect.element(permanentHeading(2)).toBeVisible();
});

it("keeps an undone row once the refetch lists it again", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  await withdrawD12();
  deliver(fullOverview({ inForce: [d23], sources: [] }), BEFORE_ANY_CHANGE);
  await row("D-12, withdrawn").getByRole("button", { name: "Undo" }).click();
  await expect.element(row("D-12, in force")).toBeVisible();
  deliver(fullOverview({ inForce: [d12Restored, d23] }));
  await expect.element(row("D-12, in force")).toBeVisible();
  expect(row("D-12, in force").elements()).toHaveLength(1);
  await expect.element(permanentHeading(2)).toBeVisible();
});

it("shows no row for a decision withdrawn here, restored elsewhere, then withdrawn elsewhere", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  await withdrawD12();
  deliver(fullOverview({ inForce: [{ ...d12, updatedAt: "2026-12-10T10:05:00.000Z" }, d23] }));
  await expect.element(row("D-12, in force")).toBeVisible();
  deliver(fullOverview({ inForce: [d23], sources: [] }));
  await expect.element(row("D-12, in force")).not.toBeInTheDocument();
  await expect.element(row("D-12, withdrawn")).not.toBeInTheDocument();
  await expect.element(permanentHeading(1)).toBeVisible();
});

it("keeps a received decision's source through Withdraw, Undo and Withdraw again", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  await withdrawD12();
  deliver(fullOverview({ inForce: [d23], sources: [] }), BEFORE_ANY_CHANGE);
  await row("D-12, withdrawn").getByRole("button", { name: "Undo" }).click();
  await projectGroup().getByRole("button", { name: "Withdraw" }).click();
  await row("D-12, withdrawn").getByRole("button", { name: "Expand D-12" }).click();
  await expect
    .element(row("D-12, withdrawn").getByRole("link", { name: "Refund webhook cleanup" }))
    .toBeVisible();
});

it("drops an undone row that was withdrawn again elsewhere", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  await withdrawD12();
  await row("D-12, withdrawn").getByRole("button", { name: "Undo" }).click();
  await expect.element(row("D-12, in force")).toBeVisible();
  deliver(fullOverview({ inForce: [d23], sources: [] }));
  await expect.element(row("D-12, in force")).not.toBeInTheDocument();
  await expect.element(row("D-12, withdrawn")).not.toBeInTheDocument();
  await expect.element(permanentHeading(1)).toBeVisible();
});

it("says why a Withdraw or Undo failed, and leaves the row as the server has it", async () => {
  setup(fullOverview());
  using toasts = vi.spyOn(toastManager, "add").mockImplementation(() => "toast");
  await using _screen = await render(view());

  server.failure = "The environment is offline.";
  await projectGroup().getByRole("button", { name: "Withdraw" }).click();
  await expect.element(projectGroup().getByRole("button", { name: "Withdraw" })).toBeEnabled();
  await expect.element(row("D-12, in force")).toBeVisible();
  expect(toasts).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "error",
      title: "Could not withdraw D-12",
      description: "The environment is offline.",
    }),
  );

  server.failure = null;
  await withdrawD12();
  server.failure = "A newer decision replaces this one, so it can't be put back in force.";
  await row("D-12, withdrawn").getByRole("button", { name: "Undo" }).click();
  await expect.element(row("D-12, withdrawn").getByRole("button", { name: "Undo" })).toBeEnabled();
  expect(toasts).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "error",
      title: "Could not put D-12 back in force",
      description: "A newer decision replaces this one, so it can't be put back in force.",
    }),
  );
});

it("keeps loaded decisions on screen when a refresh fails", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  server.overviewError = "The environment is offline.";
  server.notify();
  await expect
    .element(page.getByText("Couldn’t refresh: The environment is offline."))
    .toBeVisible();
  await expect.element(row("D-12, in force")).toBeVisible();
  await page.getByRole("button", { name: "Retry" }).click();
  expect(server.refreshes).toBe(1);
});

it("fills the pane with the error only when nothing has loaded", async () => {
  setup(null);
  server.overviewError = "The environment is offline.";
  await using _screen = await render(view());

  await expect
    .element(page.getByText("The environment is offline.", { exact: false }))
    .toBeVisible();
  await expect
    .element(page.getByText("Couldn’t refresh", { exact: false }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Retry" })).toBeVisible();
});

it("shows short dates in UTC when the side tools show UTC", async () => {
  // 01:00 UTC on 24 Dec is still 23 Dec in any zone west of UTC.
  const dated = decision({
    id: "D-30",
    text: "Freeze the schema.",
    expiry: { kind: "date", at: "2026-12-24T01:00:00.000Z" },
    createdAt: "2026-12-24T00:30:00.000Z",
  });
  setup(fullOverview({ inForce: [dated] }));
  using _utc = showUtc();
  await using _screen = await render(view());

  await expect.element(row("D-30, in force").getByText("Until 24 Dec")).toBeVisible();
});

it("shows a read-only connection its decisions with Withdraw disabled", async () => {
  setup(fullOverview(), false);
  await using _screen = await render(view());

  const withdraw = page.getByRole("button", { name: "Withdraw" });
  await expect.element(withdraw.first()).toBeDisabled();
  await expect.element(withdraw.nth(1)).toBeDisabled();
  await userEvent.hover(withdraw.first().element().parentElement!);
  await expect.element(page.getByText("This connection can’t change decisions.")).toBeVisible();
  expect(server.sent).toEqual([]);
});

it("lists History newest first, muting what is no longer in force", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  const rows = page.getByRole("listitem");
  await expect.element(rows.first()).toHaveAccessibleName("D-24, Awaiting you");
  expect(rows.elements().map((item) => item.getAttribute("aria-label"))).toEqual([
    "D-24, Awaiting you",
    "D-23, In force",
    "D-22, Withdrawn",
    "D-12, In force",
  ]);
  await expect.element(rows.nth(2)).toHaveClass(/text-muted-foreground/);
  await expect.element(rows.nth(1)).not.toHaveClass(/text-muted-foreground/);
  await expect.element(page.getByRole("button", { name: "Show older" })).not.toBeInTheDocument();
});

it("loads older History a page at a time", async () => {
  setup(fullOverview());
  const oldThread = ThreadId.make("thread-old");
  const older = decision({
    id: "D-3",
    text: "Use the staging bucket.",
    scope: project,
    source: { threadId: oldThread },
  });
  server.history = new Map([
    [0, { decisions: [d24, d23], sources: [], next: 23 }],
    [
      23,
      {
        decisions: [older],
        sources: [{ threadId: oldThread, title: "Old cleanup", archived: false }],
        next: null,
      },
    ],
  ]);
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  await expect.element(row("D-23, In force")).toBeVisible();
  await expect.element(row("D-3, In force")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Show older" }).click();
  await expect
    .element(row("D-3, In force").getByRole("link", { name: "Old cleanup" }))
    .toBeVisible();
  expect(page.getByRole("listitem").elements()).toHaveLength(3);
  await expect.element(page.getByRole("button", { name: "Show older" })).not.toBeInTheDocument();
});

it("freezes History once older pages are shown, until Refresh", async () => {
  setup(fullOverview());
  const older = decision({ id: "D-3", text: "Use the staging bucket." });
  const newest = decision({ id: "D-25", text: "Tag every release." });
  server.history = new Map([
    [0, { decisions: [d24, d23], sources: [], next: 23 }],
    [23, { decisions: [older], sources: [], next: null }],
  ]);
  server.historyPending = new Set([23]);
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  await expect.element(row("D-23, In force")).toBeVisible();
  expect(server.livePolls).toBe(1);
  await page.getByRole("button", { name: "Show older" }).click();
  await expect.element(page.getByText("Loading history…")).toBeVisible();
  expect(server.livePolls).toBe(0);
  server.historyPending.delete(23);
  server.notify();
  await expect.element(row("D-3, In force")).toBeVisible();
  const mounted = [row("D-23, In force").element(), row("D-3, In force").element()];

  server.history = new Map([
    [0, { decisions: [newest, d24], sources: [], next: 24 }],
    [23, { decisions: [older], sources: [], next: null }],
    [24, { decisions: [d23, older], sources: [], next: null }],
  ]);
  server.historyPending = new Set([24]);
  server.notify();
  await expect.element(row("D-25, In force")).not.toBeInTheDocument();
  await expect.element(page.getByText("Loading history…")).not.toBeInTheDocument();
  expect(row("D-23, In force").element()).toBe(mounted[0]);
  expect(row("D-3, In force").element()).toBe(mounted[1]);
  expect([...server.historyQueries]).toEqual(["live:0", "page:23"]);
  expect(server.livePolls).toBe(0);

  server.historyPending = new Set();
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect.element(row("D-25, In force")).toBeVisible();
  await expect.element(row("D-3, In force")).not.toBeInTheDocument();
  expect(server.livePolls).toBe(1);
  expect([...server.historyQueries]).toEqual(["live:0", "page:23"]);
});

it("re-reads In force when two overviews arrive in one millisecond", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  await withdrawD12();
  deliver(fullOverview({ inForce: [d23], sources: [] }), 5);
  await expect.element(row("D-12, withdrawn")).toBeVisible();
  deliver(fullOverview({ inForce: [{ ...d12, updatedAt: "2026-12-10T10:05:00.000Z" }, d23] }), 5);
  await expect.element(row("D-12, in force")).toBeVisible();
});

it("fits a long project name and a received decision's question in History at 280px", async () => {
  setup(fullOverview());
  const longProject = { ...project, label: `Checkout${"-service".repeat(12)}` };
  const received = decision({
    id: "D-7",
    text: "Use the staging bucket.",
    scope: longProject,
    source: { threadId: archivedThread, questionId: "Q\u200b2" },
  });
  server.history = new Map([[0, { decisions: [received], sources: [archivedSource], next: null }]]);
  await using screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  screen.container.querySelector(".w-\\[640px\\]")!.className = "w-[280px]";
  const item = row("D-7, In force");
  const asked = item.getByText(/^From your answer to/);
  await expect.element(asked).toBeVisible();
  expect(asked.element().textContent).toBe("From your answer to Q2 in");
  expect(item.element().scrollWidth).toBeLessThanOrEqual(item.element().clientWidth);
});

it("names no question when a question id is only invisible characters", async () => {
  setup(
    fullOverview({
      inForce: [{ ...d12, source: { threadId: archivedThread, questionId: "\u200b" } }],
    }),
  );
  await using _screen = await render(view());

  const from = projectGroup().getByText(/^From/);
  await expect.element(from).toBeVisible();
  expect(from.element().textContent).toBe("From");
});

it("previews what a new thread receives, its size against the cap, and what it leaves out", async () => {
  setup(
    fullOverview({
      inForce: [d12, d23, decision({ id: "D-14", text: "Over the cap.", scope: project })],
    }),
  );
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /New thread/ }).click();
  await expect.element(page.getByText("A new thread in Checkout service")).toBeVisible();
  await expect.element(page.getByText("715 of 2,000 bytes")).toBeVisible();
  await expect.element(page.getByText("about 179 tokens", { exact: false })).toBeVisible();
  await expect
    .element(page.getByRole("meter", { name: "Size against the cap" }))
    .toHaveAttribute("aria-valuenow", "715");
  const received = page.getByRole("region", { name: "What a new thread receives" });
  await expect.element(received.getByText("What a new thread started now receives")).toBeVisible();
  expect(received.element().querySelector("pre")?.textContent).toBe(fullOverview().newThread.text);
  const leftOut = page.getByRole("region", { name: "Left out" });
  await expect.element(leftOut.getByText("D-23 applies to this thread only.")).toBeVisible();
  await expect.element(leftOut.getByText("D-24 awaits your confirmation.")).toBeVisible();
  await expect
    .element(
      leftOut.getByText(
        "D-14 doesn't fit under the size cap. Only a thread with Weave's decision tools is told to read the full list.",
      ),
    )
    .toBeVisible();
});

it("says plainly when there is nothing in each view", async () => {
  setup(emptyOverview());
  server.history = new Map([[0, { decisions: [], sources: [], next: null }]]);
  await using _screen = await render(view());

  await expect
    .element(page.getByText("No overrides apply to this thread.", { exact: false }))
    .toBeVisible();
  await expect.element(page.getByText("rare, temporary exception", { exact: false })).toBeVisible();
  await expect
    .element(page.getByRole("region", { name: "Permanent guidance" }))
    .not.toBeInTheDocument();
  await page.getByRole("tab", { name: /History/ }).click();
  await expect.element(page.getByRole("region", { name: "Agent override changes" })).toBeVisible();
  expect(server.historyQueries.has("live:0")).toBe(true);
  await expect
    .element(page.getByText("No decisions yet.", { exact: false }))
    .not.toBeInTheDocument();
  await page.getByRole("tab", { name: /New thread/ }).click();
  await expect
    .element(
      page.getByText("A new thread in Checkout service starts with no decisions.", {
        exact: false,
      }),
    )
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Copy what a new thread receives" }))
    .toBeDisabled();
});

const d22Restored: Decision = { ...d22, state: "confirmed", updatedAt: "2026-12-10T11:00:00.000Z" };
const historyRow = (name: string) => page.getByRole("tabpanel").getByRole("listitem", { name });

it("restores a withdrawn decision from History and shows it in force", async () => {
  setup(fullOverview());
  server.results = { restore: d22Restored };
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  await expect.element(historyRow("D-23, In force").getByRole("button")).not.toBeInTheDocument();
  await historyRow("D-22, Withdrawn").getByRole("button", { name: "Restore" }).click();

  await expect.element(historyRow("D-22, In force")).toBeVisible();
  await expect
    .element(historyRow("D-22, In force").getByRole("button", { name: "Restore" }))
    .not.toBeInTheDocument();
  expect(server.sent).toEqual([{ command: "restore", input: { id: "D-22" } }]);
  expect(server.refreshes).toBe(1);
});

it("says inline why the server refused a Restore and keeps the row withdrawn", async () => {
  setup(fullOverview());
  server.failure =
    "The thread or project this decision came from was deleted, so it can't be put back in force.";
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  await historyRow("D-22, Withdrawn").getByRole("button", { name: "Restore" }).click();

  await expect
    .element(historyRow("D-22, Withdrawn").getByRole("alert"))
    .toHaveTextContent(
      "The thread or project this decision came from was deleted, so it can't be put back in force.",
    );
  expect(server.refreshes).toBe(0);
});

it("offers no Restore on a withdrawn decision that expired, and says why", async () => {
  setup(fullOverview());
  const expired = decision({
    id: "D-21",
    text: "Pin the SDK.",
    state: "withdrawn",
    expiry: { kind: "date", at: "2026-01-01T00:00:00.000Z" },
  });
  server.history = new Map([[0, { decisions: [expired], sources: [], next: null }]]);
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  await expect
    .element(historyRow("D-21, Withdrawn").getByText("Can't restore: its end date has passed."))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Restore" })).not.toBeInTheDocument();
});

it("disables Restore on a read-only connection", async () => {
  setup(fullOverview(), false);
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  await expect
    .element(historyRow("D-22, Withdrawn").getByRole("button", { name: "Restore" }))
    .toBeDisabled();
});

it("shows each History row's scope and end date", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  await expect
    .element(historyRow("D-12, In force").getByText("project Checkout service", { exact: false }))
    .toBeVisible();
  await expect.element(historyRow("D-12, In force").getByText("Until replaced")).toBeVisible();
});

it("shows each History row's own condition, so an edit's old and new conditions both read", async () => {
  setup(fullOverview());
  const edited = decision({
    id: "D-25",
    text: "Keep the old retry path behind a flag.",
    condition: "until the migration finishes",
    replaces: "D-23",
  });
  server.history = new Map([
    [
      0,
      {
        decisions: [
          edited,
          { ...d23, condition: "only on staging", state: "replaced", replacedBy: "D-25" },
        ],
        sources: [],
        next: null,
      },
    ],
  ]);
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  await expect
    .element(historyRow("D-25, In force").getByRole("blockquote"))
    .toHaveTextContent("Your condition: “until the migration finishes”");
  await expect
    .element(historyRow("D-23, Replaced").getByRole("blockquote"))
    .toHaveTextContent("Your condition: “only on staging”");
});

it("confirms a decision awaiting you from In force, with its scope and end date", async () => {
  setup(fullOverview());
  server.list = {
    decisions: [d24, d23],
    scopes: fullOverview().scopes,
    replaced: [],
  };
  await using _screen = await render(view());

  const awaiting = page.getByRole("region", { name: "Proposed" });
  const card = awaiting.getByRole("region", { name: "D-24: decision awaiting your confirmation" });
  await expect.element(card.getByRole("combobox", { name: "Applies to" })).toBeVisible();
  await expect.element(card.getByRole("combobox", { name: "Until" })).toBeVisible();
  await card.getByRole("button", { name: "Confirm" }).click();
  expect(server.sent).toEqual([
    {
      command: "confirm",
      input: { id: "D-24", scope: { kind: "thread" }, expiry: { kind: "replaced" } },
    },
  ]);
  expect(server.refreshes).toBe(1);
});

it("says how many turns ago each awaiting decision was proposed, above its card", async () => {
  setup(fullOverview());
  server.list = { decisions: [d24], scopes: fullOverview().scopes, replaced: [] };
  turnAges.ages = new Map([[turnAgeKey(threadRef, d24.createdAt), 2]]);
  await using _screen = await render(view());

  const awaiting = page.getByRole("region", { name: "Proposed" });
  await expect.element(awaiting.getByText("Proposed 2 turns ago")).toBeVisible();
  await expect
    .element(awaiting.getByRole("region", { name: "D-24: decision awaiting your confirmation" }))
    .toBeVisible();
  turnAges.ages = new Map();
});

it("sends History's Review to the awaiting card in In force", async () => {
  setup(fullOverview());
  server.list = { decisions: [d24], scopes: fullOverview().scopes, replaced: [] };
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  await historyRow("D-24, Awaiting you").getByRole("button", { name: "Review" }).click();
  await expect
    .element(page.getByRole("region", { name: "D-24: decision awaiting your confirmation" }))
    .toBeVisible();
});

it("keeps Waiting's focus request through a strict mount while the overview loads", async () => {
  setup(null);
  openDecisionInPanel(threadRef, "D-24");
  await using screen = await render(
    <StrictMode>
      <DecisionsView threadRef={threadRef} takesReveals />
    </StrictMode>,
  );
  await screen.rerender(
    <StrictMode>
      <DecisionsView threadRef={{ ...threadRef }} takesReveals />
    </StrictMode>,
  );
  server.list = { decisions: [d24], scopes: fullOverview().scopes, replaced: [] };
  await act(() => deliver(fullOverview()));
  const card = page.getByRole("region", { name: "D-24: decision awaiting your confirmation" });
  await expect.element(card).toBeVisible();
  expect(document.activeElement).toBe(card.element().parentElement);
});

it("opens on a decision another surface asks for, focusing its awaiting card", async () => {
  setup(fullOverview());
  server.list = { decisions: [d24], scopes: fullOverview().scopes, replaced: [] };
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  openDecisionInPanel(threadRef, "D-24");

  await expect
    .element(page.getByRole("tab", { name: /In force/ }))
    .toHaveAttribute("aria-selected", "true");
  const card = page.getByRole("region", { name: "D-24: decision awaiting your confirmation" });
  await expect.element(card).toBeVisible();
  expect(document.activeElement).toBe(card.element().parentElement);
});

it("retires a request the fresh overview does not list, so a later card keeps its place", async () => {
  setup(fullOverview({ awaiting: [] }));
  await using _screen = await render(view());

  openDecisionInPanel(threadRef, "D-24");
  // The overview on screen was read before the request, so the panel reads it again.
  await expect.poll(() => server.refreshes).toBeGreaterThan(0);
  await act(() => deliver(fullOverview({ awaiting: [] })));

  // D-24 comes to await the user later, on its own; no stale request focuses it.
  server.list = { decisions: [d24], scopes: fullOverview().scopes, replaced: [] };
  deliver(fullOverview());
  const card = page.getByRole("region", { name: "D-24: decision awaiting your confirmation" });
  await expect.element(card).toBeVisible();
  expect(document.activeElement).not.toBe(card.element().parentElement);
});

it("ignores a request for a decision that no longer awaits the user", async () => {
  setup(fullOverview({ awaiting: [] }));
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  openDecisionInPanel(threadRef, "D-24");

  await expect
    .element(page.getByRole("tab", { name: /History/ }))
    .toHaveAttribute("aria-selected", "true");
  clearDecisionFocusRequest(threadRef);
});

/** A Context tile, which holds its tab outside the view as a tile surface does. */
function ContextTile({ label }: { readonly label: string }) {
  const [tab, setTab] = useState<ContextTab>();
  return (
    <section aria-label={label}>
      <ContextView threadRef={threadRef} host="tile" tab={tab} onTabChange={setTab} />
    </section>
  );
}

/** Context tiles beside the side panel, which mounts once it opens on Context. */
function Workspace({ tiles, panel }: { readonly tiles: number; readonly panel: boolean }) {
  return (
    <div className="w-[640px]">
      {Array.from({ length: tiles }, (_, index) => (
        <ContextTile key={index} label={`Tile ${index + 1}`} />
      ))}
      {panel ? (
        <section aria-label="Side panel">
          <ContextView threadRef={threadRef} host="panel" />
        </section>
      ) : null}
    </div>
  );
}

const awaitingCard = (within: ReturnType<typeof page.getByRole>) =>
  within.getByRole("region", { name: "D-24: decision awaiting your confirmation" });

it("leaves a decision link to the side panel while a tile holds Overrides hidden behind Brief", async () => {
  setup(fullOverview());
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  server.list = { decisions: [d24], scopes: fullOverview().scopes, replaced: [] };
  await using screen = await render(<Workspace tiles={1} panel={false} />);
  const tile = page.getByRole("region", { name: "Tile 1" });
  await tile.getByRole("tab", { name: "Overrides", exact: true }).click();
  await expect.element(awaitingCard(tile)).toBeVisible();
  await tile.getByRole("tab", { name: "Brief", exact: true }).click();
  await expect.element(tile.getByRole("textbox", { name: "Thread brief" })).toBeVisible();

  await act(() => openDecisionInPanel(threadRef, "D-24"));
  await screen.rerender(<Workspace tiles={1} panel />);

  const card = awaitingCard(page.getByRole("region", { name: "Side panel" }));
  await expect.element(card).toBeVisible();
  await vi.waitFor(() => expect(document.activeElement).toBe(card.element().parentElement));
  await userEvent.keyboard("{Tab}");
  expect(card.element().contains(document.activeElement)).toBe(true);
  await expect
    .element(tile.getByRole("tab", { name: "Brief", exact: true }))
    .toHaveAttribute("aria-selected", "true");
});

it("keeps History's Review in its own tile when another tile shows the same thread", async () => {
  setup(fullOverview());
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  server.list = { decisions: [d24], scopes: fullOverview().scopes, replaced: [] };
  await using _screen = await render(<Workspace tiles={2} panel={false} />);
  const [first, second] = [1, 2].map((n) => page.getByRole("region", { name: `Tile ${n}` }));
  for (const tile of [first!, second!]) {
    await tile.getByRole("tab", { name: "Overrides", exact: true }).click();
    await tile.getByRole("tab", { name: /History/ }).click();
  }

  await first!
    .getByRole("listitem", { name: "D-24, Awaiting you" })
    .getByRole("button", { name: "Review" })
    .click();

  const card = awaitingCard(first!);
  await expect.element(card).toBeVisible();
  await vi.waitFor(() => expect(document.activeElement).toBe(card.element().parentElement));
  await expect
    .element(second!.getByRole("tab", { name: /History/ }))
    .toHaveAttribute("aria-selected", "true");
});

const inForceRow = (name: string) => page.getByRole("listitem", { name });

const added = (fields: Partial<ThreadRecordAppliedEntry> = {}): ThreadRecordAppliedEntry => ({
  kind: "decision",
  label: "Use pnpm for scripts.",
  text: "Use pnpm for scripts.",
  appliesTo: "Scripts",
  until: "2026-12-30T00:00:00.000Z",
  id: "00000000-0000-4000-8000-000000000025",
  threadId,
  revision: 1,
  position: 1,
  author: "user",
  writtenAt: "2026-12-16T00:00:00.000Z",
  state: "active",
  ...fields,
});

async function fillOverride(text: string) {
  await page.getByRole("button", { name: "Add override" }).click();
  const form = page.getByRole("region", { name: "Add override" });
  await form.getByRole("textbox", { name: "Override" }).fill(text);
  await form.getByRole("textbox", { name: "Covers" }).fill("Scripts");
  return form;
}

async function widenToProject(form: ReturnType<typeof page.getByRole>) {
  await form.getByRole("combobox", { name: "Applies to" }).click();
  await page.getByRole("option", { name: /^Project Checkout service/ }).click();
  await form.getByRole("button", { name: "Widen to Project Checkout service" }).click();
}

it("adds the user's own override to the thread record, ending a week out unless they pick another end", async () => {
  setup(fullOverview());
  server.results = { add: added() };
  using toasts = vi.spyOn(toastManager, "add").mockImplementation(() => "toast");
  await using _screen = await render(view());

  const form = await fillOverride("Use pnpm for scripts.");
  const until = form.getByRole("combobox", { name: "Until" });
  await expect.element(until).toHaveTextContent("For a week");
  await until.click();
  await expect.element(page.getByRole("option", { name: "For a week" })).toBeVisible();
  await expect
    .element(page.getByRole("option", { name: "Until replaced" }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect
    .element(form.getByRole("checkbox", { name: "Send to affected threads immediately" }))
    .not.toBeChecked();
  await form.getByRole("button", { name: "Add override" }).click();

  expect(server.sent).toEqual([
    {
      command: "add",
      input: {
        threadId,
        id: expect.any(String),
        entry: {
          kind: "decision",
          label: "Use pnpm for scripts.",
          text: "Use pnpm for scripts.",
          appliesTo: "Scripts",
          until: expect.any(String),
        },
      },
    },
  ]);
  await expect.element(form).not.toBeInTheDocument();
  expect(toasts).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "success", title: "Added Use pnpm for scripts." }),
  );
  expect(server.refreshes).toBe(1);
});

it("asks before adding an override beyond this thread, and sends the reach the user accepted", async () => {
  setup(fullOverview());
  server.results = { add: added({ scope: project }) };
  await using _screen = await render(view());

  const form = await fillOverride("Use pnpm.");
  await form.getByRole("combobox", { name: "Applies to" }).click();
  await page.getByRole("option", { name: /^Project Checkout service/ }).click();

  await expect
    .element(
      form
        .getByRole("alert")
        .getByText(
          "6 more threads, and threads created later, will receive this once you confirm it.",
          { exact: false },
        ),
    )
    .toBeVisible();
  await expect.element(form.getByRole("button", { name: "Add override" })).toBeDisabled();
  await form.getByRole("button", { name: "Widen to Project Checkout service" }).click();
  await form.getByRole("button", { name: "Add override" }).click();

  expect(server.sent).toEqual([
    {
      command: "add",
      input: expect.objectContaining({ scope: project, widening: { threadCount: 7 } }),
    },
  ]);
  await expect.element(form).not.toBeInTheDocument();
});

it("asks again when a widened scope's reach changes before Add, and sends the count accepted", async () => {
  setup(fullOverview());
  server.results = { add: added({ scope: project }) };
  await using _screen = await render(view());

  const form = await fillOverride("Use pnpm.");
  await widenToProject(form);

  // A new thread joins the project before the user adds the override.
  const grown = fullOverview().scopes.map((option) =>
    option.scope.kind === "project" ? { ...option, threadCount: 8 } : option,
  );
  deliver(fullOverview({ scopes: grown }));
  await expect
    .element(form.getByRole("alert").getByText("7 more threads", { exact: false }))
    .toBeVisible();
  await expect.element(form.getByRole("button", { name: "Add override" })).toBeDisabled();
  await form.getByRole("button", { name: "Widen to Project Checkout service" }).click();
  await form.getByRole("button", { name: "Add override" }).click();

  expect(server.sent).toEqual([
    {
      command: "add",
      input: expect.objectContaining({ scope: project, widening: { threadCount: 8 } }),
    },
  ]);
});

it("asks for the reach again when the server says it changed", async () => {
  setup(fullOverview());
  server.failure = new ThreadRecordError({ code: "widen" });
  await using _screen = await render(view());

  const form = await fillOverride("Use pnpm.");
  await widenToProject(form);
  await form.getByRole("button", { name: "Add override" }).click();

  await expect
    .element(form.getByRole("button", { name: "Widen to Project Checkout service" }))
    .toBeVisible();
  await expect.element(form.getByRole("button", { name: "Add override" })).toBeDisabled();
});

it("sends an override at once on request and shows each running thread's outcome until Done", async () => {
  setup(fullOverview());
  server.results = {
    add: added({
      immediateDelivery: {
        threads: [
          { threadId, outcome: "steered" },
          { threadId: archivedThread, outcome: "failed" },
        ],
      },
    }),
  };
  using toasts = vi.spyOn(toastManager, "add").mockImplementation(() => "toast");
  await using _screen = await render(view());

  const form = await fillOverride("Use pnpm.");
  await expect
    .element(form.getByText("They keep working and are not interrupted.", { exact: false }))
    .toBeVisible();
  await form.getByRole("checkbox", { name: "Send to affected threads immediately" }).click();
  await form.getByRole("button", { name: "Add override" }).click();

  expect(server.sent).toEqual([
    { command: "add", input: expect.objectContaining({ sendImmediately: true }) },
  ]);
  const report = page.getByRole("region", { name: "Override added" });
  await expect
    .element(
      report.getByText("Sent to 1 of 2 running agents without stopping them.", { exact: false }),
    )
    .toBeVisible();
  const outcomes = report.getByRole("list", { name: "Immediate send by thread" });
  await expect
    .element(outcomes.getByText("Sent into its running turn. The agent keeps working."))
    .toBeVisible();
  await expect
    .element(outcomes.getByText("Sending failed. It gets this on its next turn."))
    .toBeVisible();
  expect(toasts).not.toHaveBeenCalled();
  expect(server.refreshes).toBe(1);

  await report.getByRole("button", { name: "Done" }).click();
  await expect.element(report).not.toBeInTheDocument();
});

it("says plainly when no agent was running to send to", async () => {
  setup(fullOverview());
  server.results = { add: added({ immediateDelivery: { threads: [] } }) };
  await using _screen = await render(view());

  const form = await fillOverride("Use pnpm.");
  await form.getByRole("checkbox", { name: "Send to affected threads immediately" }).click();
  await form.getByRole("button", { name: "Add override" }).click();

  await expect
    .element(
      page
        .getByRole("region", { name: "Override added" })
        .getByText(
          "No agent it reaches was running, so nothing was sent now. Threads get it on their next turn.",
        ),
    )
    .toBeVisible();
});

it("warns when a server that predates scoped adds saved a wider override for this thread only", async () => {
  setup(fullOverview());
  server.results = { add: added() };
  await using _screen = await render(view());

  const form = await fillOverride("Use pnpm.");
  await widenToProject(form);
  await form.getByRole("checkbox", { name: "Send to affected threads immediately" }).click();
  await form.getByRole("button", { name: "Add override" }).click();

  const report = page.getByRole("region", { name: "Override added" });
  await expect
    .element(report.getByText("This server saved it for this thread only", { exact: false }))
    .toBeVisible();
  await expect
    .element(report.getByText("This server can’t send overrides immediately", { exact: false }))
    .toBeVisible();
  expect(server.sent).toHaveLength(1);
});

it("retries an add whose reply was lost with the same entry id, so it is never added twice", async () => {
  setup(fullOverview());
  server.failure = "socket closed";
  await using _screen = await render(view());

  const form = await fillOverride("Use pnpm.");
  await form.getByRole("button", { name: "Add override" }).click();
  await expect
    .element(form.getByRole("alert"))
    .toHaveTextContent(
      "The connection failed before the server answered, so the override may already be added. Trying again won’t add it twice.",
    );

  server.failure = null;
  server.results = { add: added() };
  await form.getByRole("button", { name: "Add override" }).click();

  expect(server.sent).toHaveLength(2);
  const [first, second] = server.sent as Array<{ input: { id: string } }>;
  expect(second!.input.id).toBe(first!.input.id);
  await expect.element(form).not.toBeInTheDocument();
});

it("keeps History open when the user picks it before a requested card loads", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  openDecisionInPanel(threadRef, "D-24");
  await page.getByRole("tab", { name: /History/ }).click();
  // The awaiting list arrives after the user moved on.
  server.list = { decisions: [d24], scopes: fullOverview().scopes, replaced: [] };
  server.notify();
  await expect
    .element(page.getByRole("tab", { name: /History/ }))
    .toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: /In force/ }).click();
  const card = page.getByRole("region", { name: "D-24: decision awaiting your confirmation" });
  await expect.element(card).toBeVisible();
  expect(document.activeElement).not.toBe(card.element().parentElement);
});

it("still says a moved decision was withdrawn", async () => {
  setup(fullOverview());
  const old: Decision = { ...d23, state: "replaced", replacedBy: "D-25" };
  const moved = decision({
    id: "D-25",
    text: d23.text,
    scope: project,
    replaces: "D-23",
    state: "withdrawn",
    updatedAt: "2026-12-10T10:01:00.000Z",
  });
  server.history = new Map([[0, { decisions: [moved, old], sources: [], next: null }]]);
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  const row = historyRow("D-25, Withdrawn");
  await expect.element(row.getByText("moved from", { exact: false })).toBeVisible();
  await expect.element(row.getByText("· withdrawn", { exact: false })).toBeVisible();
});

it("keeps the Add form open and says why the server refused it", async () => {
  setup(fullOverview());
  server.failure = new ThreadRecordError({ code: "invalid" });
  await using _screen = await render(view());

  const form = await fillOverride("Use pnpm.");
  await form.getByRole("button", { name: "Add override" }).click();

  await expect
    .element(form.getByRole("alert"))
    .toHaveTextContent(new ThreadRecordError({ code: "invalid" }).message);
  await expect.element(form.getByRole("textbox", { name: "Override" })).toHaveValue("Use pnpm.");
});

it("widens this thread's decision only after the user accepts its reach, keeping Withdraw apart", async () => {
  setup(fullOverview());
  const moved = decision({ id: "D-25", text: d23.text, scope: project, replaces: "D-23" });
  server.results = { rescope: moved };
  await using _screen = await render(view());

  await expect
    .element(inForceRow("D-12, in force").getByRole("button", { name: "Change scope" }))
    .not.toBeInTheDocument();
  await inForceRow("D-23, in force").getByRole("button", { name: "Change scope" }).click();
  const editor = page.getByRole("group", { name: "Change the scope of D-23" });
  await expect.element(editor.getByRole("button", { name: "Change scope" })).toBeDisabled();
  await editor.getByRole("combobox", { name: "Applies to" }).click();
  await page.getByRole("option", { name: /^Project Checkout service/ }).click();
  await expect.element(editor.getByRole("button", { name: "Change scope" })).toBeDisabled();
  await editor.getByRole("button", { name: "Widen to Project Checkout service" }).click();
  await expect
    .element(editor.getByText("Saved as a new decision that replaces D-23", { exact: false }))
    .toBeVisible();
  await editor.getByRole("button", { name: "Change scope" }).click();

  expect(server.sent).toEqual([
    {
      command: "rescope",
      input: {
        id: "D-23",
        from: { kind: "thread" },
        scope: project,
        widening: { threadCount: 7 },
      },
    },
  ]);
  await expect.element(editor).not.toBeInTheDocument();
});

it("says how many threads lose a decision moved to a narrower scope", async () => {
  const own = decision({ id: "D-26", text: "Run the linter.", scope: project });
  setup(fullOverview({ inForce: [own, d23] }));
  server.results = {
    rescope: decision({ id: "D-27", text: own.text, replaces: "D-26" }),
  };
  await using _screen = await render(view());

  await inForceRow("D-26, in force").getByRole("button", { name: "Change scope" }).click();
  const editor = page.getByRole("group", { name: "Change the scope of D-26" });
  await editor.getByRole("combobox", { name: "Applies to" }).click();
  await page.getByRole("option", { name: /^This thread/ }).click();

  await expect
    .element(editor.getByRole("alert"))
    .toHaveTextContent("6 threads stop receiving it from their next turn.");
  await editor.getByRole("button", { name: "Change scope" }).click();
  expect(server.sent).toEqual([
    { command: "rescope", input: { id: "D-26", from: project, scope: { kind: "thread" } } },
  ]);
});

it("labels a scope change in History on both the old and the new decision", async () => {
  setup(fullOverview());
  const old: Decision = { ...d23, state: "replaced", replacedBy: "D-25" };
  const moved = decision({ id: "D-25", text: d23.text, scope: project, replaces: "D-23" });
  server.history = new Map([[0, { decisions: [moved, old], sources: [], next: null }]]);
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  await expect
    .element(
      historyRow("D-25, In force").getByText("moved from this thread, replaces D-23", {
        exact: false,
      }),
    )
    .toBeVisible();
  await expect
    .element(
      historyRow("D-23, Replaced").getByText("moved to project Checkout service as D-25", {
        exact: false,
      }),
    )
    .toBeVisible();
});

it("edits this thread's decision in force beside Withdraw, and Cancel sends nothing", async () => {
  setup(fullOverview());
  const edited = decision({ id: "D-27", text: "Keep the old retry path.", replaces: "D-23" });
  server.results = { correct: edited };
  using toasts = vi.spyOn(toastManager, "add").mockImplementation(() => "toast");
  await using _screen = await render(view());

  await expect
    .element(inForceRow("D-12, in force").getByRole("button", { name: "Edit D-12" }))
    .not.toBeInTheDocument();
  const edit = inForceRow("D-23, in force").getByRole("button", { name: "Edit D-23" });
  await edit.click();
  const form = page.getByRole("region", { name: "Edit D-23" });
  const wording = form.getByRole("textbox", { name: "Decision" });
  await expect.element(wording).toHaveValue(d23.text);
  await expect.element(form.getByRole("button", { name: "Save edit" })).toBeDisabled();
  await userEvent.fill(wording, "Keep the old retry path.");
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect.element(form).not.toBeInTheDocument();
  expect(server.sent).toEqual([]);

  await edit.click();
  await expect.element(wording).toHaveValue(d23.text);
  await userEvent.fill(wording, "Keep the old retry path.");
  await form.getByRole("textbox", { name: "Condition" }).fill("unless the flag is gone");
  await form.getByRole("button", { name: "Save edit" }).click();

  expect(server.sent).toEqual([
    {
      command: "correct",
      input: {
        id: "D-23",
        text: "Keep the old retry path.",
        condition: "unless the flag is gone",
        confirmed: { threadId, updatedAt: d23.updatedAt },
      },
    },
  ]);
  await expect.element(form).not.toBeInTheDocument();
  expect(toasts).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "success", title: "D-23 now reads as you wrote it, as D-27" }),
  );
});

it("keeps the Edit form open and reads In force again when the decision changed since", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  await inForceRow("D-23, in force").getByRole("button", { name: "Edit D-23" }).click();
  const form = page.getByRole("region", { name: "Edit D-23" });
  await userEvent.fill(form.getByRole("textbox", { name: "Decision" }), "Drop the retry path.");
  // A newer read of the decision does not move the edit onto what the user never saw.
  deliver(fullOverview({ inForce: [d12, { ...d23, updatedAt: "2026-12-10T08:00:00.000Z" }] }));
  server.failure = new DecisionError({ code: "state" });
  const refreshes = server.refreshes;
  await form.getByRole("button", { name: "Save edit" }).click();

  await expect
    .element(form.getByRole("alert"))
    .toHaveTextContent(new DecisionError({ code: "state" }).message);
  expect(server.sent).toEqual([
    {
      command: "correct",
      input: {
        id: "D-23",
        text: "Drop the retry path.",
        confirmed: { threadId, updatedAt: d23.updatedAt },
      },
    },
  ]);
  expect(server.refreshes).toBeGreaterThan(refreshes);
  await expect
    .element(form.getByRole("textbox", { name: "Decision" }))
    .toHaveValue("Drop the retry path.");
});

it("keeps Edit and Withdraw whole inside a narrow panel", async () => {
  setup(fullOverview());
  await using _screen = await render(view("w-[280px]"));

  const own = inForceRow("D-23, in force");
  const bounds = own.element().getBoundingClientRect();
  for (const name of ["Edit D-23", "Withdraw", "Change scope"]) {
    const button = own.getByRole("button", { name, exact: true });
    await expect.element(button).toBeVisible();
    const box = button.element().getBoundingClientRect();
    expect(box.left, name).toBeGreaterThanOrEqual(bounds.left);
    expect(box.right, name).toBeLessThanOrEqual(bounds.right);
  }
  await own.getByRole("button", { name: "Edit D-23" }).click();
  await expect
    .element(
      page.getByRole("region", { name: "Edit D-23" }).getByRole("button", { name: "Cancel" }),
    )
    .toBeVisible();
});

it("disables Edit on a read-only connection", async () => {
  setup(fullOverview(), false);
  await using _screen = await render(view());

  await expect
    .element(inForceRow("D-23, in force").getByRole("button", { name: "Edit D-23" }))
    .toBeDisabled();
});
