import type { InitiativeGoalRow } from "@weave/client-runtime/goals";
import { EnvironmentId, GroupId } from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";

const state = vi.hoisted(() => ({
  reads: 0,
  queries: new Map<string, unknown>(),
  entries: [] as unknown[],
  server: "new" as "new" | "old" | "broken" | "cut",
}));
vi.mock(import("./state"), async (original) => {
  const groupTimeline = ({ input: { reportsSince } }: { input: { reportsSince: string } }) => {
    const { queries } = state;
    if (!queries.has(reportsSince)) {
      queries.set(
        reportsSince,
        Atom.make(() => {
          state.reads++;
          const { server, entries } = state;
          if (server === "broken") return AsyncResult.fail("unreadable");
          return AsyncResult.success(
            server === "old"
              ? { entries: [], nextBeforeSequence: null }
              : { reportsSince, entries, nextBeforeSequence: server === "cut" ? 1 : null },
          );
        }),
      );
    }
    return queries.get(reportsSince) as Atom.Atom<unknown>;
  };
  return { ...(await original()), groupTimeline: groupTimeline as never };
});

import { ArcNews } from "./ArcNews";
import { beginArcVisit, rememberArcVisit } from "./arcVisit";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-09T18:00:00.000Z");
const environmentId = EnvironmentId.make("environment");
const arcId = GroupId.make("00000000-0000-4000-8000-0000000000ff");
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
let count = 0;
let away = 0;

/** A goal whose reports came the given hours ago, oldest first. */
const goal = (
  name: string,
  reports: ReadonlyArray<readonly [hours: number, summary: string, report?: object]>,
): InitiativeGoalRow => {
  const id = GroupId.make(`00000000-0000-4000-8000-${String(++count).padStart(12, "0")}`);
  for (const [hours, summary, report] of reports)
    if (hours < away)
      state.entries.unshift({
        sequence: state.entries.length + 1,
        occurredAt: ago(hours),
        changes: [],
        evidence: { goalId: id, report: { kind: "implementation", summary, ...report } },
      });
  const reportedAt = ago(Math.min(...reports.map(([hours]) => hours)));
  return {
    goal: { id, name, kind: "goal", status: "active", notes: "", reportedAt, createdAt: ago(99) },
    assignments: [],
  } as unknown as InitiativeGoalRow;
};
const failed = { kind: "review", result: "failed" };
const installed = { kind: "install", result: "passed" };
const onGoal = vi.fn();
const show = (goals: readonly InitiativeGoalRow[], width = 900, blocked: string[] = []) =>
  render(
    <div className="@container/arcs" style={{ width }}>
      <ArcNews
        environmentId={environmentId}
        arcId={arcId}
        goals={goals}
        blockedAbove={new Set(blocked)}
        onGoal={onGoal}
        quiet={<p>The last changes</p>}
      />
    </div>,
  );
/** Opens on a device that last showed this arc the given hours ago. */
const lastSeen = (hours: number) => {
  vi.setSystemTime(NOW);
  localStorage.clear();
  state.reads = 0;
  state.queries.clear();
  state.entries = [];
  state.server = "new";
  away = hours;
  onGoal.mockReset();
  rememberArcVisit(environmentId, arcId, {
    since: null,
    until: NOW - hours * HOUR,
    seenAt: NOW - hours * HOUR,
  });
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
};

/** What the news count from when the arc is opened tomorrow. */
const nextSince = () => beginArcVisit(environmentId, arcId, NOW + 24 * HOUR).since;

it("counts as seen only what was on screen, by the time the server gave it", async () => {
  using _clock = lastSeen(5);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  using _visibility = { [Symbol.dispose]: () => visibility.mockRestore() };
  const goals = [goal("Basket", [[3, "Phones are next."]])];
  {
    await using _hidden = await show(goals);
    await expect.element(page.getByText("Phones are next.")).toBeVisible();
  }
  expect(nextSince()).toBe(NOW - 5 * HOUR);
  await using _screen = await show(goals);
  await expect.element(page.getByText("Phones are next.")).toBeVisible();
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(nextSince()).toBe(NOW - 3 * HOUR);
});

it("says when the server left older news out", async () => {
  using _clock = lastSeen(5);
  const goals = [goal("Basket", [[3, "Phones are next."]])];
  state.server = "cut";
  await using _screen = await show(goals);
  await expect.element(page.getByText("Older news isn't shown.")).toBeVisible();
});

it("tells one sentence for each goal since the last visit, what went wrong first", async () => {
  using _clock = lastSeen(5);
  const leak = goal("Card log", [[2, "The log holds card numbers.\nDetails", failed]]);
  await using _screen = await show([
    goal("Basket", [[3, "Phones are next."]]),
    goal("Checkout", [[1, "Guests can pay without an account.", installed]]),
    leak,
    goal("Old news", [[9, "Long before the visit."]]),
  ]);
  const headings = page.getByRole("heading", { level: 4 });
  await expect.element(headings.first()).toBeVisible();
  expect(headings.elements().map((heading) => heading.textContent)).toEqual([
    "Went wrong",
    "Works now",
    "In progress",
  ]);
  await expect.element(page.getByText("Long before the visit.")).not.toBeInTheDocument();
  await expect.element(page.getByText("Details")).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: /The log holds card numbers/ }));
  expect(onGoal.mock.calls).toEqual([[leak.goal.id, 1]]);
});

it("no longer says that a goal went wrong once something was built after it", async () => {
  using _clock = lastSeen(5);
  await using _screen = await show([
    goal("Card log", [
      [3, "The log holds card numbers.", failed],
      [1, "The log keeps no card numbers."],
    ]),
  ]);
  await expect.element(page.getByText("The log keeps no card numbers.")).toBeVisible();
  await expect.element(page.getByRole("heading", { name: "Went wrong" })).not.toBeInTheDocument();
});

it("shows the goal's name where a report says nothing itself", async () => {
  using _clock = lastSeen(5);
  await using _screen = await show([
    goal("Card log", [[1, "Both commits need fixes before landing.", failed]]),
    goal("Addresses", [[2, "Landed and installed.", installed]]),
  ]);
  await expect
    .element(page.getByRole("button", { name: /^Card log.*Something went wrong here/ }))
    .toBeVisible();
  // Delivered, but its goal is not done.
  await expect
    .element(page.getByRole("button", { name: /^Addresses.*It works now/ }))
    .toBeVisible();
  await expect.element(page.getByText(/need fixes/)).not.toBeInTheDocument();
});

it("says in one line that nothing is new, and offers the last changes", async () => {
  using _clock = lastSeen(5);
  await using _screen = await show([goal("Old news", [[9, "Long before the visit."]])]);
  await expect.element(page.getByRole("heading", { name: /^Nothing new since/ })).toBeVisible();
  // A quiet arc reads nothing.
  expect(state.reads).toBe(0);
  await expect.element(page.getByText("The last changes", { exact: true })).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Show the last changes" }));
  await expect.element(page.getByText("The last changes", { exact: true })).toBeVisible();
});

it("does not call a goal stuck that a narrow page lists as blocked right above", async () => {
  using _clock = lastSeen(5);
  const halted = (name: string, status: string, statusReason: string) => {
    const row = goal(name, [[9, "Too old"]]);
    return { ...row, goal: { ...row.goal, status, statusReason, statusChangedAt: ago(1) } };
  };
  const tax = halted("Tax", "blocked", "The office is closed.") as InitiativeGoalRow;
  const logo = halted("Logo", "paused", "Waits for a drawing.") as InitiativeGoalRow;
  const above = [tax.goal.id];
  const stuck = page.getByRole("list", { name: "Stuck" }).getByRole("listitem");
  {
    await using _wide = await show([tax, logo], 900, above);
    await expect.element(stuck.nth(1)).toBeVisible();
  }
  {
    await using _narrow = await show([tax, logo], 390, above);
    await expect.element(stuck).toBeVisible();
    expect(stuck.elements().map(({ textContent }) => textContent)).toEqual([
      expect.stringContaining("Waits for a drawing."),
    ]);
  }
  await using _alone = await show([tax], 390, above);
  await expect.element(page.getByText("The office is closed.")).not.toBeVisible();
  expect(page.getByRole("heading").elements()).toEqual([]);
});

it("reads the reports of all goals at once", async () => {
  using _clock = lastSeen(50);
  await using _screen = await show(
    Array.from({ length: 15 }, (_, index) =>
      goal(`Goal ${index}`, [[index + 1, `Sentence ${index}`]]),
    ),
  );
  await userEvent.click(page.getByRole("button", { name: "12 more" }));
  await expect.element(page.getByText("Sentence 14")).toBeVisible();
  expect(state.reads).toBe(1);
});

it.each(["old", "broken"] as const)("names the goals where a server is %s", async (server) => {
  using _clock = lastSeen(5);
  const goals = [goal("Basket", [[3, "Phones are next."]])];
  state.server = server;
  await using _screen = await show(goals);
  await expect.element(page.getByRole("button", { name: /^Basket/ })).toBeVisible();
  await expect.element(page.getByText(/Could not read the reports/)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Show the last changes" }));
  await expect.element(page.getByText("The last changes", { exact: true })).toBeVisible();
  // What was not read was not seen.
  expect(nextSince()).toBe(NOW - 5 * HOUR);
});
