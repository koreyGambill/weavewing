import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  AuthStandardClientScopes,
  GroupId,
  GroupMembershipId,
  GoalReviewId,
  type GroupProjection,
  IsoDateTime,
  RuntimeRequestId,
  WS_METHODS,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { randomUUID } from "~/lib/utils";
import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import "~/index.css";
import { DEFAULT_SIDEBAR_LIST } from "~/components/sidebar/sidebarFields";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useToolSidebarStore } from "~/toolSidebarStore";
import {
  answerStream,
  dispatchedCommands,
  emitThreadShell,
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  goOffline,
  installFakeEnvironment,
  PROJECT_ID,
  publishGroups,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { useGoalReviewStore } from "./initiative/goalReviews";
import { act, render } from "../../test/render";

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

// Every thread row asks what its thread waits on, once per render.
const rowRenders = new Map<string, number>();
vi.mock(import("~/components/sidebar/useThreadWait"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useThreadWait: (thread) => {
      rowRenders.set(thread.id, (rowRenders.get(thread.id) ?? 0) + 1);
      return actual.useThreadWait(thread);
    },
  };
});

// Each heading asks what its arc, or its folder's arcs, need, once per render.
const headingRenders = { arc: 0, folder: 0 };
vi.mock(import("~/state/threadStandings"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useArcAttention: (environmentId, arcId) => {
      headingRenders.arc += 1;
      return actual.useArcAttention(environmentId, arcId);
    },
    useAttentionAmong: (arcKeys) => {
      headingRenders.folder += 1;
      return actual.useAttentionAmong(arcKeys);
    },
  };
});

// The chat view asks which thread it shows, once per render.
let chatRenders = 0;
vi.mock(import("~/hooks/useActiveThreadRef"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useActiveThreadRef: (thread) => {
      chatRenders += 1;
      return actual.useActiveThreadRef(thread);
    },
  };
});

/** Resolves once two looks in a row, half a second apart, read the same. */
async function untilAtRest(read: () => string) {
  let last = "";
  await expect
    .poll(
      () => {
        const before = last;
        last = read();
        return last === before;
      },
      { interval: 500, timeout: 8000 },
    )
    .toBe(true);
}

async function mountArcs(
  stack: AsyncDisposableStack,
  options: {
    fields?: Record<string, boolean>;
    /** Puts the first arc in Shelf, and Shelf in another folder. */
    nested?: boolean;
    /** Pins the lead, which leads only the second arc, and puts the open thread in both arcs. */
    pinnedLead?: boolean;
    /** Gives the first arc a blocked goal, with or without the open thread on it. */
    blockedGoal?: "with thread" | "alone";
    /** Adds a thread that is in no arc, with a helper under it. */
    aside?: boolean;
    /** How many goals of the first arc are marked for the user with no thread on them. */
    markedGoals?: number;
    /** How many questions the lead asks about the first marked goal. */
    questions?: number;
    /** How many reviews a goal of the first arc offers. */
    offers?: number;
  } = {},
) {
  await page.viewport(1440, 900);
  const askedId = GroupId.make(randomUUID());
  const lead: FakeThread = {
    ...threadWithHistory("lead", 1),
    shell: {
      ...(options.questions && {
        waiting: Array.from({ length: options.questions }, (_, index) => ({
          kind: "question" as const,
          ref: `Q${index}`,
          key: `question-${index}`,
          title: `Question ${index}?`,
          state: "open" as const,
          targetGroupId: askedId,
        })),
        waitingCounts: { question: options.questions, task: 0 },
      }),
      ...(options.pinnedLead ? { pinnedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z") } : {}),
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("lead-request"),
        kind: "user_input",
        createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
      },
    },
  };
  const loose = threadWithHistory("loose", 1);
  const aside = threadWithHistory("aside", 1);
  const asideHelper = { ...threadWithHistory("helper", 1), subagentOf: aside.id };
  const now = IsoDateTime.make("2026-01-01T00:00:00.000Z");
  const arc = (name: string, order: number, led: boolean, parentId: GroupId | null = null) => ({
    id: GroupId.make(randomUUID()),
    name,
    homeProject: { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
    parentId,
    kind: "initiative" as const,
    notes: "",
    notesEditedAt: null,
    order,
    status: "active" as const,
    statusChangedAt: null,
    leadThread: led ? scopeThreadRef(ENVIRONMENT_ID, lead.id) : null,
    briefRef: null,
    trackerLinks: [],
    // Arcs as old as each other would be listed by their random ids.
    createdAt: IsoDateTime.make(`2026-01-01T00:00:0${order}.000Z`),
    updatedAt: now,
  });
  const plain = (name: string, parentId: GroupId | null = null) => ({
    ...arc(name, 2, false, parentId),
    kind: "group" as const,
    status: null,
  });
  const outer = plain("Cupboard");
  const folder = plain("Shelf", options.nested ? outer.id : null);
  const arcs = [
    arc("Led arc", 0, options.pinnedLead !== true, options.nested ? folder.id : null),
    arc("Second led arc", 1, true),
  ];
  const stuck = {
    ...arc("Ship it", 0, false, arcs[0]!.id),
    kind: "goal" as const,
    status: "blocked" as const,
    statusReason: "Waits for the app store",
  };
  const marked = Array.from({ length: options.markedGoals ?? 0 }, (_, index) => ({
    ...arc(`Decide ${index}`, index + 1, false, arcs[0]!.id),
    ...(index === 0 ? { id: askedId } : {}),
    kind: "goal" as const,
    status: "needs_you" as const,
  }));
  const groupCommands = vi.fn();
  const member = (group: { readonly id: GroupId }, thread: FakeThread) => ({
    id: GroupMembershipId.make(randomUUID()),
    groupId: group.id,
    thread: scopeThreadRef(ENVIRONMENT_ID, thread.id),
    relation: "member" as const,
    order: 0,
    addedBy: { kind: "user" as const },
    createdAt: now,
    updatedAt: now,
  });
  const snapshot: GroupProjection = {
    sequence: 1,
    groups: [
      ...arcs,
      folder,
      ...(options.nested ? [outer] : []),
      ...(options.blockedGoal ? [stuck] : []),
      ...marked,
      ...(options.offers
        ? [
            {
              ...arc("Look at it", 9, false, arcs[0]!.id),
              kind: "goal" as const,
              openReviews: Array.from({ length: options.offers }, (_, index) => ({
                id: GoalReviewId.make(randomUUID()),
                question: `Clear ${index}?`,
                offeredAt: now,
              })),
            },
          ]
        : []),
    ],
    memberships: options.pinnedLead
      ? [member(arcs[0]!, loose), member(arcs[1]!, lead), member(arcs[1]!, loose)]
      : [
          ...arcs.map((group) => member(group, lead)),
          ...(options.blockedGoal === "with thread"
            ? [member(arcs[0]!, loose), member(stuck, loose)]
            : []),
        ],
  };
  stack.use(
    installFakeEnvironment([lead, loose, ...(options.aside ? [aside, asideHelper] : [])], {
      acceptCommands: true,
      scopes: [...AuthStandardClientScopes],
      groups: {
        snapshot,
        importGroups: () => snapshot,
        dispatch: ({ commands }) => {
          groupCommands(commands);
          return snapshot;
        },
      },
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarList: {
      ...DEFAULT_SIDEBAR_LIST,
      changes: { compact: options.fields ?? {}, detailed: {} },
    },
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${loose.id}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  return { lead, loose, asideHelper, router, arcs, folder, groupCommands, snapshot, stuck };
}

const foldArrow = (arc: string) =>
  page.getByRole("button", { name: `Threads of ${arc}`, exact: true });
const foldArc = (arc: string) => act(() => (foldArrow(arc).element() as HTMLElement).click());

it("opens an arc from its name and folds it from its arrow, with the pointer and the keyboard", async () => {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => {
    useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  });
  const { lead, arcs, router } = await mountArcs(stack);
  const name = page.getByRole("button", { name: "Led arc", exact: true });
  const arrow = foldArrow("Led arc");
  const isListed = () => document.querySelector(`li[data-thread-item*="${lead.id}"]`) !== null;
  const shownArc = () => {
    const { view, arc, revealSection } = useToolSidebarStore.getState();
    return view === "work-map" && JSON.stringify([arc, revealSection]).includes(arcs[0]!.id);
  };
  await expect.element(arrow).toHaveAttribute("aria-expanded", "true");
  const { width, height } = arrow.element().getBoundingClientRect();
  expect(Math.min(width, height)).toBeGreaterThanOrEqual(24);
  const thread = router.state.location.pathname;

  await act(() => (arrow.element() as HTMLElement).click());
  await expect.element(arrow).toHaveAttribute("aria-expanded", "false");
  await expect.poll(isListed).toBe(false);
  expect(shownArc()).toBe(false);

  // The arrow keys fold from the name, which stays focused, and from the arrow.
  await act(() => (name.element() as HTMLElement).focus());
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(arrow).toHaveAttribute("aria-expanded", "true");
  await expect.element(name).toHaveFocus();
  await act(() => (arrow.element() as HTMLElement).focus());
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(arrow).toHaveAttribute("aria-expanded", "false");
  await userEvent.keyboard("{Enter}");
  await expect.element(arrow).toHaveAttribute("aria-expanded", "true");
  expect(shownArc()).toBe(false);

  await act(() => (name.element() as HTMLElement).focus());
  await userEvent.keyboard("{Enter}");
  await expect.poll(shownArc).toBe(true);
  await expect.element(arrow).toHaveAttribute("aria-expanded", "true");
  expect(router.state.location.pathname).toBe(thread);
});

it("lists a thread under one of its arcs, names the others, and opens it from what it needs", async () => {
  await using stack = new AsyncDisposableStack();
  const { lead, loose, router } = await mountArcs(stack, { fields: { closedNeed: true } });
  const headings = page.getByTestId("sidebar-arc-heading");
  const rowUnder = (name: string) => {
    const heading = [...document.querySelectorAll('[data-testid="sidebar-arc-heading"]')].find(
      (item) => item.querySelector("[data-sidebar-row]")?.textContent === name,
    );
    return heading?.nextElementSibling?.getAttribute("data-thread-item") ?? null;
  };
  await expect.element(headings.filter({ hasText: "Second led arc" })).toBeVisible();
  await expect.poll(() => rowUnder("Led arc")).toContain(lead.id);
  expect(document.querySelectorAll(`li[data-thread-item*="${lead.id}"]`)).toHaveLength(1);

  const others = page.getByRole("button", { name: /is also in 1 other arc/ });
  await act(() => (others.element() as HTMLElement).focus());
  await userEvent.keyboard("{Enter}");
  const choice = page.getByRole("menuitemradio", { name: "Second led arc" });
  await expect.element(choice).toBeVisible();
  await act(() => (choice.element() as HTMLElement).click());
  await expect.poll(() => rowUnder("Second led arc")).toContain(lead.id);
  expect(document.querySelectorAll(`li[data-thread-item*="${lead.id}"]`)).toHaveLength(1);
  // Choosing an arc is not opening the thread.
  expect(router.state.location.pathname).toContain(loose.id);

  // The other arc shows it as a symbol the arrow keys reach, and says where its row is.
  const symbol = page.getByRole("button", { name: /^Open Thread lead.*shown in Second led arc$/ });
  await act(() =>
    (page.getByRole("button", { name: "Led arc", exact: true }).element() as HTMLElement).focus(),
  );
  // It starts closed, as it only points at rows elsewhere.
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(symbol).toBeVisible();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(symbol).toHaveFocus();
  await act(() =>
    (
      page
        .getByRole("button", { name: "shown in Second led arc", exact: true })
        .element() as HTMLElement
    ).click(),
  );
  await expect
    .element(page.getByRole("button", { name: "Second led arc", exact: true }))
    .toHaveFocus();

  // Closed, the arc keeps to its one line whatever a saved setting asks for, and says the question
  // in its description. Its thread opens from its symbol.
  const heading = page.getByRole("button", { name: "Second led arc", exact: true });
  await foldArc("Second led arc");
  await expect.element(heading).toHaveAccessibleDescription(/Thread lead: Waiting for your answer/);
  await expect
    .element(page.getByRole("button", { name: "Waiting for your answer", exact: true }))
    .not.toBeInTheDocument();
  await act(() =>
    (
      headings
        .filter({ hasText: "Second led arc" })
        .getByRole("button", { name: /^Open Thread lead, needs you/ })
        .element() as HTMLElement
    ).click(),
  );
  await expect.poll(() => router.state.location.pathname).toContain(lead.id);
});

/** The first arc's line and what it draws at the width the list has now. */
function readArcLine() {
  const heading = [
    ...document.querySelectorAll<HTMLElement>('[data-testid="sidebar-arc-heading"]'),
  ].find((item) => item.querySelector("[data-sidebar-row]")?.textContent === "Led arc")!;
  const line = heading.firstElementChild as HTMLElement;
  const box = line.getBoundingClientRect();
  const inside = (element: Element | null | undefined) => {
    if (!element) return false;
    const { top, bottom, left, right } = element.getBoundingClientRect();
    const clip = (element.closest("[data-arc-symbols], [data-arc-count]") ??
      line)!.getBoundingClientRect();
    return (
      right > left &&
      top >= box.top - 0.5 &&
      bottom <= box.bottom + 0.5 &&
      left >= clip.left - 0.5 &&
      right <= clip.right + 0.5
    );
  };
  const name = line.querySelector<HTMLElement>("[data-sidebar-row] span")!;
  const symbols = [...line.querySelectorAll("[data-arc-symbols] button")];
  return {
    height: Math.round(heading.getBoundingClientRect().height * 10) / 10,
    first: line.textContent!.slice(0, "Led arc".length),
    nameStart: name.getBoundingClientRect().left - box.left,
    symbols: symbols.filter(inside).length,
    number: inside(line.querySelector("[data-arc-count] > :last-child")),
    nameCut: name.scrollWidth > name.clientWidth,
    ringLast: line.lastElementChild!.querySelector("svg")?.getAttribute("aria-label") ?? "",
    marks: [...line.querySelectorAll("[data-work-status]")]
      .filter((mark) => mark.closest("[data-arc-symbols]") === null && inside(mark))
      .map((mark) => mark.getAttribute("data-work-status")),
  };
}

it("keeps an arc on one line as slim as a folder, and lets go of symbols, numbers, then the name", async () => {
  await using stack = new AsyncDisposableStack();
  await mountArcs(stack, { blockedGoal: "with thread", markedGoals: 2 });
  const arc = page
    .getByTestId("sidebar-arc-heading")
    .getByRole("button", { name: "Led arc", exact: true });
  await expect.element(arc).toBeVisible();
  const folder = page.getByTestId("sidebar-area-heading").getByRole("button").first();
  const slim = Math.round(folder.element().getBoundingClientRect().height * 10) / 10;
  const list = arc.element().closest<HTMLElement>(".\\@container\\/thread-list")!;
  const seen: string[] = [];
  for (const state of ["open", "closed"]) {
    if (state === "closed") await foldArc("Led arc");
    for (let width = 420; width >= 130; width -= 10) {
      list.style.width = `${width}px`;
      const line = readArcLine();
      expect(line).toMatchObject({ height: slim, first: "Led arc", nameStart: 20 });
      expect(line.marks).toEqual(["needs you", "blocked"]);
      expect(line.ringLast).toBe("Arc: 3 need you, 1 blocked, 0 of 3 goals done");
      if (state === "open") expect(line.symbols).toBe(0);
      if (line.nameCut) expect(line.number).toBe(false);
      if (!line.number) expect(line.symbols).toBe(0);
      const stage =
        line.symbols > 0 ? "symbols" : line.number ? "number" : line.nameCut ? "cut" : "name";
      if (seen.at(-1) !== `${state} ${stage}`) seen.push(`${state} ${stage}`);
    }
    list.style.width = "";
  }
  expect(seen.filter((stage) => !stage.endsWith(" name"))).toEqual([
    "open number",
    "open cut",
    "closed symbols",
    "closed number",
    "closed cut",
  ]);
});

/** WCAG contrast of two CSS colors, the second one opaque. */
function contrast(front: string, back: string) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const luminance = (...colors: string[]) => {
    for (const color of colors) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
    const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [one, two] = [luminance(back, front), luminance(back)];
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
}

it.each(["light", "dark"])(
  "keeps an arc's name, ring and marks readable in %s mode",
  async (theme) => {
    await using stack = new AsyncDisposableStack();
    stack.defer(() => document.documentElement.classList.remove("dark"));
    await mountArcs(stack, { markedGoals: 2 });
    await expect.element(page.getByTestId("sidebar-arc-heading").first()).toBeVisible();
    document.documentElement.classList.toggle("dark", theme === "dark");
    const heading = page.getByTestId("sidebar-arc-heading").first().element();
    const token = (name: string) => {
      const probe = heading.appendChild(document.createElement("i"));
      probe.style.color = `var(${name})`;
      const { color } = getComputedStyle(probe);
      probe.remove();
      return color;
    };
    const sidebar = token("--sidebar");
    const name = getComputedStyle(heading.querySelector("button span")!).color;
    expect(contrast(name, sidebar)).toBeGreaterThanOrEqual(4.5);
    const track = getComputedStyle(heading.querySelector("[data-ring-track]")!).stroke;
    expect(contrast(track, sidebar)).toBeGreaterThanOrEqual(3);
    const disc = heading.querySelector('[data-work-status="needs you"] path')!;
    expect(contrast(getComputedStyle(disc).stroke, sidebar)).toBeGreaterThanOrEqual(3);
  },
);

it("keeps a row's mark in reach under the pointer, away from snooze and settle", async () => {
  await using stack = new AsyncDisposableStack();
  const { loose, lead, router } = await mountArcs(stack, { blockedGoal: "with thread" });
  await act(() => router.navigate({ to: `/${ENVIRONMENT_ID}/${lead.id}` as never }));
  const row = page.getByTestId("sidebar-row-quiet").filter({ hasText: loose.title });
  const mark = row.getByRole("img", { name: "Blocked: Waits for the app store" });
  await expect.element(mark).toBeVisible();
  // Rows above it still arrive while the app starts.
  await untilAtRest(() => String(mark.element().getBoundingClientRect().top));
  const before = mark.element().getBoundingClientRect();
  const titleBefore = row.getByText(loose.title, { exact: true }).element().getBoundingClientRect();
  await userEvent.hover(mark);
  const settle = row.getByRole("button", { name: "Settle thread" });
  await expect.element(settle).toBeVisible();
  const box = mark.element().getBoundingClientRect();
  expect([box.left, box.top]).toEqual([before.left, before.top]);
  const title = row.getByText(loose.title, { exact: true }).element().getBoundingClientRect();
  expect(title.width).toBe(titleBefore.width);
  const pill = settle.element().parentElement!.getBoundingClientRect();
  expect(pill.left >= box.right || pill.top >= box.bottom).toBe(true);
  const under = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  expect(mark.element().contains(under)).toBe(true);
  await expect
    .element(page.getByText("Blocked: Waits for the app store", { exact: true }))
    .toBeVisible();
  // The shift guard ignores presses on rows that moved in the last 500ms, as this one did on load.
  using _clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 1e9);
  await userEvent.click(mark);
  await expect.poll(() => router.state.location.pathname).toContain(loose.id);
  expect(dispatchedCommands().filter(({ type }) => type === "thread.settle")).toEqual([]);
});

it("renders no row when a goal's note changes, and only its own when a goal is unblocked", async () => {
  await using stack = new AsyncDisposableStack();
  const { snapshot, stuck, loose } = await mountArcs(stack, { blockedGoal: "with thread" });
  await expect
    .element(page.getByRole("img", { name: "Blocked: Waits for the app store" }).first())
    .toBeVisible();
  const change = (over: object) => ({
    ...snapshot,
    groups: snapshot.groups.map((group) => (group.id === stuck.id ? { ...group, ...over } : group)),
  });
  // Rows still draw while the app starts, so the count begins once they rest.
  await untilAtRest(() => JSON.stringify([...rowRenders]));
  rowRenders.clear();
  await act(() => publishGroups(change({ notes: "Sent it in." })));
  console.info(`row renders after a note: ${JSON.stringify([...rowRenders])}`);
  expect([...rowRenders]).toEqual([]);
  await act(() => publishGroups(change({ status: "active", statusReason: undefined })));
  await expect
    .element(page.getByRole("img", { name: "Blocked: Waits for the app store" }))
    .not.toBeInTheDocument();
  expect([...rowRenders.keys()]).toEqual([loose.id]);
});

it("redraws one row, no heading and no chat when a helper of an unrelated thread starts", async () => {
  await using stack = new AsyncDisposableStack();
  const { asideHelper } = await mountArcs(stack, { blockedGoal: "with thread", aside: true });
  await expect.element(page.getByTestId("sidebar-arc-heading").first()).toBeVisible();
  await untilAtRest(() => JSON.stringify([headingRenders, chatRenders, ...rowRenders]));
  expect(chatRenders).toBeGreaterThan(0);
  Object.assign(headingRenders, { arc: 0, folder: 0 });
  rowRenders.clear();
  chatRenders = 0;
  await act(() => emitThreadShell({ ...asideHelper, shell: { status: "running" } }));
  await expect
    .element(
      page
        .getByTestId(/^sidebar-row/)
        .filter({ hasText: "aside" })
        .getByRole("img", { name: "Working", exact: true }),
    )
    .toBeVisible();
  console.info(`heading renders after a helper starts: ${JSON.stringify(headingRenders)}`);
  expect(headingRenders).toEqual({ arc: 0, folder: 0 });
  expect([...rowRenders.keys()]).toEqual([asideHelper.subagentOf]);
  expect(chatRenders).toBe(0);
});

it("hides a closed arc's symbols from screen readers while they do not fit", async () => {
  await using stack = new AsyncDisposableStack();
  await mountArcs(stack, { blockedGoal: "with thread", markedGoals: 2 });
  const heading = page.getByTestId("sidebar-arc-heading").filter({ hasText: /^Led arc/ });
  const arc = heading.getByRole("button", { name: "Led arc", exact: true });
  await foldArc("Led arc");
  const symbols = heading.getByRole("button", { name: /^Open Thread/ });
  const list = arc.element().closest<HTMLElement>(".\\@container\\/thread-list")!;
  list.style.width = "420px";
  await expect.poll(() => symbols.elements().length).toBe(2);
  list.style.width = "150px";
  await expect.poll(() => symbols.elements().length).toBe(0);
  list.style.width = "420px";
  await expect.poll(() => symbols.elements().length).toBe(2);
});

it("counts what an arc needs the same in the sidebar, the goal list and Workmap", async () => {
  await using stack = new AsyncDisposableStack();
  localStorage.setItem("weave:workmap:mode:v1", '"canvas"');
  localStorage.setItem("weave:workmap:panel-scope:v1", '"all"');
  stack.defer(() => localStorage.clear());
  // Three questions on one goal, a mark on another, and the lead's own request.
  await mountArcs(stack, { blockedGoal: "with thread", markedGoals: 2, questions: 3 });
  await expect
    .element(
      page.getByTestId("sidebar-arc-heading").getByRole("img", { name: "5 need you", exact: true }),
    )
    .toBeVisible();
  const { dispatch } = useToolSidebarStore.getState();
  await act(() => dispatch({ type: "show", view: "work-map", section: "work-map:initiative" }));
  await expect
    .element(page.getByRole("treeitem", { name: /^Led arc/ }))
    .toHaveAccessibleName("Led arc, 5 need you, 1 blocked, 0 of 3 goals done");
  await act(() => dispatch({ type: "show", view: "work-map", section: "work-map:workmap" }));
  const map = page
    .getByRole("group", { name: "Workmap canvas" })
    .getByRole("region", { name: "Led arc", exact: true });
  await expect.element(map.getByText("5 need you", { exact: true })).toBeVisible();
  await expect.element(map.getByText("1 blocked", { exact: true })).toBeVisible();

  // The list names each goal's status on its mark too.
  // The views are tabs in a wide panel and a menu in a narrow one.
  await act(() => dispatch({ type: "resize", width: 640 }));
  await userEvent.click(page.getByRole("tab", { name: "List", exact: true }));
  await expect
    .element(
      page
        .getByRole("list", { name: "Thread loose work items" })
        .getByRole("img", { name: "Blocked: Waits for the app store" }),
    )
    .toBeVisible();
});

it("shows a blocked goal on its thread's row, and on the arc once no row or symbol does", async () => {
  await using stack = new AsyncDisposableStack();
  const { loose } = await mountArcs(stack, { blockedGoal: "with thread" });
  const row = page.getByTestId("sidebar-row-quiet").filter({ hasText: loose.title });
  await expect.element(row).toBeVisible();
  expect(row.element().closest("[data-thread-item]")!.getAttribute("data-thread-item")).toContain(
    loose.id,
  );
  await expect
    .element(row.getByRole("img", { name: "Blocked: Waits for the app store" }))
    .toBeVisible();
  await foldArc("Led arc");
  await expect
    .element(page.getByRole("button", { name: /^Open Thread loose, blocked/ }))
    .toBeVisible();
});

it("keeps the arcs, folders and marks of a computer that stops answering, and asks nothing there", async () => {
  await using stack = new AsyncDisposableStack();
  await mountArcs(stack, { blockedGoal: "with thread", markedGoals: 1, nested: true });
  const arc = page.getByTestId("sidebar-arc-heading").filter({ hasText: /^Led arc/ });
  await expect.element(arc.getByRole("img", { name: "2 need you" })).toBeVisible();

  const offline = stack.use(await act(() => goOffline()));
  await expect
    .element(arc.getByRole("img", { name: "1 blocked, last known", exact: true }))
    .toBeVisible();
  const why = /isn't answering, so this is the last known state/;
  await expect
    .element(arc.getByRole("button", { name: "Led arc" }))
    .toHaveAccessibleDescription(why);
  await expect
    .element(page.getByRole("button", { name: "Shelf", exact: true }))
    .toHaveAccessibleDescription(why);
  await expect
    .element(
      page.getByRole("img", { name: "Blocked: Waits for the app store (last known)" }).first(),
    )
    .toBeVisible();
  await expect
    .element(page.getByRole("img", { name: "State unknown, its computer is offline" }).first())
    .toBeVisible();
  expect(document.querySelector("[data-sidebar-needs]")).toBeNull();
  expect(document.querySelector('[data-work-status="needs you"]')).toBeNull();

  // Back, but silent about its groups: the lead asks again, and the goal's old mark still counts no more.
  using _silent = answerStream(WS_METHODS.groupsSubscribe);
  offline[Symbol.dispose]();
  await expect
    .element(arc.getByRole("img", { name: "1 needs you", exact: true }), { timeout: 10_000 })
    .toBeVisible();
  await expect
    .element(arc.getByRole("button", { name: "Led arc" }))
    .toHaveAccessibleDescription(why);
});

it("counts an arc's offered reviews apart from what it needs, and opens them", async () => {
  await using stack = new AsyncDisposableStack();
  await mountArcs(stack, { offers: 2 });
  stack.defer(() => useGoalReviewStore.getState().close());
  const heading = page.getByTestId("sidebar-arc-heading").filter({ hasText: /^Led arc/ });
  const eye = heading.getByRole("button", { name: "2 reviews offered, open", exact: true });
  await expect.element(eye).toBeVisible();
  // The lead's own request is all that the arc needs.
  await expect
    .element(heading.getByRole("img", { name: "1 needs you", exact: true }))
    .toBeVisible();
  const arc = heading.getByRole("button", { name: "Led arc", exact: true });
  expect(arc.element().getAttribute("aria-description")).not.toMatch(/review/i);
  // Rows still settle at the start, and the sidebar ignores a pointer on one that just moved.
  await act(() => (eye.element() as HTMLElement).click());
  await expect.element(page.getByRole("dialog").getByText("Review 1 of 2")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  // The press did not fold the arc.
  await expect.element(arc).toBeVisible();
  await expect.element(foldArrow("Led arc")).toHaveAttribute("aria-expanded", "true");
  await expect
    .element(page.getByRole("button", { name: /offered, open$/ }).nth(1))
    .not.toBeInTheDocument();
});

it("marks an arc whose blocked goal has no thread", async () => {
  await using stack = new AsyncDisposableStack();
  await mountArcs(stack, { blockedGoal: "alone" });
  await expect
    .element(page.getByTestId("sidebar-arc-heading").getByRole("img", { name: "1 blocked" }))
    .toBeVisible();
});

it("highlights the folder an arc is dragged over in Recency, and moves the arc there", async () => {
  await using stack = new AsyncDisposableStack();
  const { arcs, folder, groupCommands } = await mountArcs(stack);
  const heading = (testId: string, name: string) =>
    page.getByTestId(testId).filter({ hasText: name });
  const shelf = heading("sidebar-area-heading", "Shelf");
  await expect.element(shelf).toBeVisible();
  // Folders take drops once the server has said the user may change them.
  await expect
    .element(page.getByRole("button", { name: "Shelf folder actions" }))
    .toBeInTheDocument();
  // The list slides rows into place as it loads.
  const restsInPlace = (row: HTMLElement) =>
    row.getBoundingClientRect().top - row.parentElement!.getBoundingClientRect().top ===
    row.offsetTop;
  await expect.poll(() => restsInPlace(shelf.element() as HTMLElement)).toBe(true);
  const arc = heading("sidebar-arc-heading", "Second led arc").element();
  const drag = (type: string, target: Element) => {
    const box = target.getBoundingClientRect();
    return act(() =>
      target.dispatchEvent(
        new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: box.x + 40,
          clientY: box.y + box.height / 2,
          dataTransfer: new DataTransfer(),
        }),
      ),
    );
  };
  await drag("dragstart", arc);
  await drag("dragover", shelf.element());
  // Recency decides the place, so a line would point at the wrong one.
  expect(document.querySelector('[data-testid="sidebar-group-drop-indicator"]')).toBeNull();
  const area = page.getByTestId("sidebar-group-drop-area").element().getBoundingClientRect();
  const row = shelf.element().getBoundingClientRect();
  expect(area.top).toBeCloseTo(row.top);
  expect(area.bottom).toBeGreaterThan(row.bottom);
  await drag("drop", shelf.element());
  expect(document.querySelector('[data-testid="sidebar-group-drop-area"]')).toBeNull();
  await vi.waitFor(() =>
    expect(groupCommands).toHaveBeenLastCalledWith([
      { type: "group.move", groupId: arcs[1]!.id, parentId: folder.id, order: 0 },
    ]),
  );
});

it("forks into the arc that lists the thread when another arc's lead is pinned", async () => {
  await using stack = new AsyncDisposableStack();
  const { arcs, loose } = await mountArcs(stack, { pinnedLead: true });
  await expect
    .element(page.getByTestId("sidebar-arc-heading").filter({ hasText: "Second led arc" }))
    .toBeVisible();
  const listing = () =>
    [...document.querySelectorAll('[data-testid="sidebar-arc-heading"]')].find((heading) =>
      heading.nextElementSibling?.getAttribute("data-thread-item")?.includes(loose.id),
    );
  await expect
    .poll(() => listing()?.querySelector("[data-sidebar-row]")?.textContent)
    .toBe("Led arc");
  const fork = page.getByRole("button", { name: "Fork from this response" });
  await expect.element(fork).toBeInTheDocument();
  await act(() => (fork.element() as HTMLElement).click());
  await expect
    .poll(() => dispatchedCommands().find(({ type }) => type === "thread.fork"))
    .toMatchObject({ sourceThreadId: loose.id, initiativeId: arcs[0]!.id });
});

it("lists a folder inside another, and counts it in the outer one while that is closed", async () => {
  await using stack = new AsyncDisposableStack();
  const { lead } = await mountArcs(stack, { nested: true });
  const folder = (name: string) =>
    page.getByTestId("sidebar-area-heading").getByRole("button", { name, exact: true });
  const parentOf = (row: Element) =>
    document.querySelector(`[data-sidebar-row="${row.getAttribute("data-sidebar-parent")}"]`);
  await expect.element(folder("Shelf")).toBeVisible();
  const [outer, inner] = [folder("Cupboard").element(), folder("Shelf").element()];
  // The arrow keys step in and out along these.
  expect(parentOf(inner)).toBe(outer);
  expect(parentOf(page.getByRole("button", { name: "Led arc", exact: true }).element())).toBe(
    inner,
  );

  await act(() => (outer as HTMLElement).click());
  await expect.element(folder("Shelf")).not.toBeInTheDocument();
  expect(document.querySelector(`li[data-thread-item*="${lead.id}"]`)).toBeNull();
  await expect
    .element(
      page
        .getByTestId("sidebar-area-heading")
        .getByRole("button", { name: /^Open Thread lead, needs you/ }),
    )
    .toBeVisible();
  await expect.element(folder("Cupboard")).toHaveAccessibleDescription("Needs you");
  // The question itself stays out of a closed heading until the user asks for it.
  await expect
    .element(page.getByRole("button", { name: "Waiting for your answer", exact: true }))
    .not.toBeInTheDocument();
});
