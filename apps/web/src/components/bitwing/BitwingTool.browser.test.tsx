import { act, render } from "../../../test/render";
import { RegistryContext } from "@effect/atom-react";
import {
  BitwingError,
  EnvironmentId,
  ThreadId,
  type BitwingGroup,
  type BitwingTicketDetail,
  type BitwingTicketSummary,
} from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { DeferEnvironmentQueries } from "../../state/query";

type Result<A> = AsyncResult.AsyncResult<A, BitwingError>;

const summary = (id: number, title: string, status = "triage"): BitwingTicketSummary => ({
  key: `BW-${id}`,
  title,
  status,
  priority: "P2",
  repo: "shop",
  labels: ["ui"],
  group: "G-4",
  updatedAt: "2026-12-12T16:00:00Z",
});

const detail = (ticket: BitwingTicketSummary): BitwingTicketDetail => ({
  ...ticket,
  stage: ticket.status.replaceAll("_", " "),
  turn: "agent",
  body: "## Summary\n\nShow the tickets a thread links beside the thread, with the group tree and search.",
  createdAt: "2026-12-01T09:00:00Z",
  comments: [
    {
      id: 1,
      author: "lead",
      body: "Tickets and groups come first.",
      createdAt: "2026-12-10T10:00:00Z",
    },
  ],
});

const groups: ReadonlyArray<BitwingGroup> = [
  {
    key: "G-1",
    title: "Side tools for each product",
    status: "in_flight",
    complete: false,
    ticketCount: 4,
    openTicketCount: 3,
    updatedAt: "2026-12-11T12:00:00Z",
  },
  {
    key: "G-4",
    parent: "G-1",
    title:
      "Ticket panel with a deliberately long title that has to truncate in a narrow side panel",
    status: "triage",
    complete: false,
    ticketCount: 3,
    openTicketCount: 3,
    updatedAt: "2026-12-12T12:00:00Z",
  },
];

const state = vi.hoisted(() => ({
  tickets: null as unknown as Atom.Writable<Result<{ tickets: unknown[]; total: number }>>,
  ticketRequests: [] as Array<Record<string, unknown>>,
  ticketReads: new Map<string, number>(),
  ticketFailure: new Set<string>(),
  threadTargets: [] as Array<unknown>,
  details: new Map<string, unknown>(),
  groups: [] as ReadonlyArray<unknown>,
  view: null as unknown as Atom.Writable<unknown>,
  rechecks: [] as Array<unknown>,
  on: { kind: "ready", installs: false, status: { bitwing: { state: "on" } } } as unknown,
}));

vi.mock(import("../../state/bitwing"), async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const Cause = await import("effect/Cause");
  const { BitwingError } = await import("@weave/contracts");
  state.tickets = Atom.make(AsyncResult.initial(true)) as never;
  const groupsAtom = Atom.make(() => AsyncResult.success({ groups: state.groups }));
  const ticketAtoms = new Map<string, Atom.Atom<unknown>>();
  // Reading a ticket counts a CLI read, so a refresh shows up as another read.
  const ticketAtom = (key: string) => {
    let atom = ticketAtoms.get(key);
    if (!atom) {
      atom = Atom.make(() => {
        state.ticketReads.set(key, (state.ticketReads.get(key) ?? 0) + 1);
        return state.ticketFailure.has(key)
          ? AsyncResult.failure(Cause.fail(new BitwingError({ reason: "not-found" })))
          : AsyncResult.success(state.details.get(key));
      });
      ticketAtoms.set(key, atom);
    }
    return atom;
  };
  return {
    bitwingTickets: Object.assign(
      (target: { input: Record<string, unknown> }) => {
        state.ticketRequests.push(target.input);
        return state.tickets;
      },
      { permissionAtom: () => Atom.make(true) },
    ),
    bitwingTicket: (target: { input: { key: string } }) => ticketAtom(target.input.key),
    bitwingGroups: () => groupsAtom,
    bitwingThreadTickets: (target: { keys: ReadonlyArray<string> } | null) => {
      state.threadTargets.push(target);
      return target === null
        ? Atom.make([])
        : Atom.make((get) =>
            target.keys.map((key) => {
              const result = get(ticketAtom(key)) as Result<BitwingTicketDetail>;
              return {
                ticket: result._tag === "Success" ? result.value : null,
                pending: false,
                error: result._tag === "Failure" ? "Bitwing has no ticket with that key." : null,
              };
            }),
          );
    },
  } as never;
});
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  state.view = Atom.make<unknown>(state.on);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      wingTools: (() => state.view) as never,
      refreshWingTools: { permissionAtom: () => Atom.make(true) } as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => async (target: unknown) => {
    state.rechecks.push(target);
  }) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: ((environmentId: string) => ({ label: environmentId })) as never,
  useEnvironments: (() => ({ environments: [{}, {}] })) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => false) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useThreadLinkableMessages: (() => [
    { type: "user_message", text: "Pick up BW-1 and check BW-3.", startedAt: null },
  ]) as never,
}));
vi.mock(import("../ChatMarkdown"), () => ({
  default: (({ text }: { text: string }) => (
    <div className="whitespace-pre-wrap">{text}</div>
  )) as never,
}));

import { BitwingTool } from "./BitwingTool";

const laptop = EnvironmentId.make("laptop");
const desktop = EnvironmentId.make("desktop");
const threadOn = (environmentId: EnvironmentId) =>
  scopeThreadRef(environmentId, ThreadId.make("thread-1"));
const list = [
  summary(1, "Show tickets and groups beside the thread", "in_flight"),
  summary(2, "Search every ticket from the side panel", "ready"),
  summary(3, "Render ticket descriptions and comments as Markdown in the detail pane"),
];
for (const ticket of list) state.details.set(ticket.key, detail(ticket));
state.groups = groups;

// Captures stay out of Git and are copied into evidence after a run.
const CAPTURES = "__screenshots__/bitwing";

function panel(
  registry: AtomRegistry.AtomRegistry,
  options: { width: number; environmentId?: EnvironmentId; deferred?: boolean },
) {
  return (
    <RegistryContext.Provider value={registry}>
      <DeferEnvironmentQueries value={options.deferred ?? false}>
        <div
          data-testid="frame"
          className="flex h-[560px] flex-col border bg-background"
          style={{ width: options.width }}
        >
          <BitwingTool
            threadRef={threadOn(options.environmentId ?? laptop)}
            width={options.width}
          />
        </div>
      </DeferEnvironmentQueries>
    </RegistryContext.Provider>
  );
}

const loadTickets = (registry: AtomRegistry.AtomRegistry) =>
  act(() => registry.set(state.tickets, AsyncResult.success({ tickets: list, total: 37 })));

it("shows a failure that follows tickets it already loaded", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(panel(registry, { width: 800 }));
  await userEvent.click(screen.getByRole("tab", { name: "Tickets" }));
  await loadTickets(registry);
  await expect.element(screen.getByText(list[0]!.title)).toBeVisible();
  const loaded = registry.get(state.tickets);
  await act(() =>
    registry.set(
      state.tickets,
      AsyncResult.failure(Cause.fail(new BitwingError({ reason: "off" })), {
        previousSuccess: Option.some(loaded as never),
      }),
    ),
  );
  await expect
    .element(
      screen.getByRole("alert").getByText("Bitwing is off or not installed on this computer."),
    )
    .toBeVisible();
  expect(screen.getByText(list[0]!.title).query()).toBeNull();
});

it("starts fresh and names the machine when the panel moves to another machine", async () => {
  const registry = AtomRegistry.make();
  const screen = await render(panel(registry, { width: 800 }));
  await using _screen = screen;
  await userEvent.click(screen.getByRole("button", { name: list[0]!.title }));
  await expect.element(screen.getByRole("article", { name: "Ticket BW-1" })).toBeVisible();
  await expect.element(screen.getByText("laptop", { exact: true })).toBeVisible();
  await screen.rerender(panel(registry, { width: 800, environmentId: desktop }));
  await expect.element(screen.getByText("desktop", { exact: true })).toBeVisible();
  expect(screen.getByRole("article", { name: "Ticket BW-1" }).query()).toBeNull();
});

it("refreshes this thread's tickets and the open ticket from Refresh", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(panel(registry, { width: 800 }));
  await userEvent.click(screen.getByRole("button", { name: list[2]!.title }));
  await expect.element(screen.getByRole("article", { name: "Ticket BW-3" })).toBeVisible();
  const before = {
    one: state.ticketReads.get("BW-1") ?? 0,
    three: state.ticketReads.get("BW-3") ?? 0,
  };
  await userEvent.click(screen.getByRole("button", { name: "Refresh from Bitwing" }));
  await expect.poll(() => state.ticketReads.get("BW-1") ?? 0).toBeGreaterThan(before.one);
  expect(state.ticketReads.get("BW-3") ?? 0).toBeGreaterThan(before.three);
});

it("shows a thread ticket's failure instead of its stale title", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(panel(registry, { width: 800 }));
  await expect.element(screen.getByText(list[0]!.title)).toBeVisible();
  state.ticketFailure.add("BW-1");
  await userEvent.click(screen.getByRole("button", { name: "Refresh from Bitwing" }));
  await expect.element(screen.getByText("Bitwing has no ticket with that key.")).toBeVisible();
  expect(screen.getByText(list[0]!.title).query()).toBeNull();
  state.ticketFailure.delete("BW-1");
});

it("closes details that cover a narrow list when leaving for the groups", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(panel(registry, { width: 400 }));
  await userEvent.click(screen.getByRole("button", { name: list[0]!.title }));
  const article = screen.getByRole("article", { name: "Ticket BW-1" });
  await expect.element(article).toHaveFocus();
  await page.screenshot({
    path: `${CAPTURES}/narrow-detail-light.png`,
    element: screen.getByTestId("frame"),
  });
  await userEvent.click(screen.getByRole("button", { name: "G-4" }));
  await expect.element(screen.getByRole("button", { name: "Back to groups" })).toBeVisible();
  expect(article.query()).toBeNull();
  await loadTickets(registry);
  await expect.element(screen.getByRole("table", { name: "Tickets in G-4" })).toBeVisible();
  await page.screenshot({
    path: `${CAPTURES}/narrow-group-light.png`,
    element: screen.getByTestId("frame"),
  });
  await userEvent.click(screen.getByRole("button", { name: list[1]!.title }));
  await userEvent.click(screen.getByRole("button", { name: "Back to groups" }));
  await expect.element(screen.getByRole("table", { name: "Bitwing groups" })).toBeVisible();
});

it("closes details with Escape and returns focus to the row that opened them", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(panel(registry, { width: 400 }));
  await userEvent.click(screen.getByRole("button", { name: list[0]!.title }));
  await expect.element(screen.getByRole("article", { name: "Ticket BW-1" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect
    .element(screen.getByRole("article", { name: "Ticket BW-1" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: list[0]!.title })).toHaveFocus();
});

it("reads every ticket on the Tickets tab even with a group open on Groups", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(panel(registry, { width: 800 }));
  await userEvent.click(screen.getByRole("tab", { name: "Groups" }));
  await userEvent.click(screen.getByRole("button", { name: groups[1]!.title }));
  await userEvent.click(screen.getByRole("tab", { name: "Tickets" }));
  await loadTickets(registry);
  await expect.element(screen.getByRole("table", { name: "Bitwing tickets" })).toBeVisible();
  expect(state.ticketRequests.at(-1)).toEqual({});
  await expect.element(screen.getByRole("searchbox", { name: "Search all tickets" })).toBeVisible();
});

it("reads no thread tickets while the host defers queries", async () => {
  state.threadTargets.length = 0;
  await using _screen = await render(panel(AtomRegistry.make(), { width: 800, deferred: true }));
  expect(state.threadTargets.length).toBeGreaterThan(0);
  expect(state.threadTargets.every((target) => target === null)).toBe(true);
});

it("keeps titles readable beside open details in a wide panel", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1000, 700);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const registry = AtomRegistry.make();
  await using screen = await render(panel(registry, { width: 760 }));
  await userEvent.click(screen.getByRole("tab", { name: "Tickets" }));
  await loadTickets(registry);
  await userEvent.click(screen.getByRole("button", { name: list[0]!.title }));
  await expect.element(screen.getByRole("article", { name: "Ticket BW-1" })).toBeVisible();
  const selectedKey = screen.getByRole("cell", { name: "BW-1", exact: true });
  const otherKey = screen.getByRole("cell", { name: "BW-2", exact: true });
  expect(getComputedStyle(selectedKey.element()).boxShadow).not.toBe(
    getComputedStyle(otherKey.element()).boxShadow,
  );
  const title = screen.getByRole("button", { name: list[1]!.title }).element();
  expect(title.getBoundingClientRect().width).toBeGreaterThan(160);
  await page.screenshot({
    path: `${CAPTURES}/wide-detail-light.png`,
    element: screen.getByTestId("frame"),
  });
  document.documentElement.classList.add("dark");
  await page.screenshot({
    path: `${CAPTURES}/wide-detail-dark.png`,
    element: screen.getByTestId("frame"),
  });
  await userEvent.click(screen.getByRole("tab", { name: "Groups" }));
  await expect.element(screen.getByRole("table", { name: "Bitwing groups" })).toBeVisible();
  await page.screenshot({
    path: `${CAPTURES}/wide-groups-dark.png`,
    element: screen.getByTestId("frame"),
  });
  document.documentElement.classList.remove("dark");
});

it("offers to check Bitwing again when its status cannot be reached", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(panel(registry, { width: 400 }));
  await act(() => registry.set(state.view, { kind: "unreachable" }));
  const retry = screen.getByRole("button", { name: "Try again" });
  await expect.element(retry).toBeVisible();
  state.rechecks.length = 0;
  await userEvent.click(retry);
  expect(state.rechecks).toEqual([{ environmentId: laptop, input: {} }]);
  await act(() => registry.set(state.view, state.on));
  await expect
    .element(screen.getByRole("table", { name: "Tickets linked to this thread" }))
    .toBeVisible();
});
