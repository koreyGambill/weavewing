import { createMemoryHistory } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  AuthStandardClientScopes,
  GroupId,
  GroupMembershipId,
  IsoDateTime,
  type GroupProjection,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS, type SidebarList } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
// The drop indicator is positioned from measured layout, which needs the app's styles.
import "~/index.css";
import { DEFAULT_SIDEBAR_LIST } from "~/components/sidebar/sidebarFields";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { updateSidebarSetting } from "~/hooks/useSidebarList";
import { randomUUID } from "~/lib/utils";
import { getRouter } from "~/router";
import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { runningClock } from "../../test/runningClock";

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

function keyOf(thread: FakeThread) {
  return scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
}

function rowOf(thread: FakeThread) {
  return document.querySelector<HTMLElement>(`li[data-thread-item="${CSS.escape(keyOf(thread))}"]`);
}

function shownOrder(threads: readonly FakeThread[]) {
  const keys = new Map(threads.map((thread) => [keyOf(thread), thread.title] as const));
  return [...document.querySelectorAll<HTMLElement>("li[data-thread-item]")]
    .map((row) => keys.get(row.dataset.threadItem ?? ""))
    .filter((title) => title !== undefined);
}

/** Commands a drop sends; opening a thread's route sends a visit, which no drop does. */
function threadCommands() {
  return dispatchedCommands().filter((command) => command.type !== "thread.visit");
}

function pointer(type: string, x: number, y: number) {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    isPrimary: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    clientX: x,
    clientY: y,
  });
}

function rowIn(thread: FakeThread, section: string) {
  return document.querySelector<HTMLElement>(
    `li[data-thread-item="${CSS.escape(keyOf(thread))}"][data-thread-group="${CSS.escape(section)}"]`,
  );
}

function sectionOrder(threads: readonly FakeThread[], section: string) {
  return threads
    .map((thread) => ({ thread, row: rowIn(thread, section) }))
    .filter((entry) => entry.row !== null)
    .toSorted((a, b) =>
      a.row!.compareDocumentPosition(b.row!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    )
    .map(({ thread }) => thread.title);
}

/** Drags a row like a hand: press, travel in steps, release at the target's top edge. */
async function dragAbove(source: FakeThread, target: FakeThread) {
  await dragRowAbove(
    () => rowOf(source)!,
    () => rowOf(target)!,
  );
}

async function dragRowAbove(
  source: () => HTMLElement,
  target: () => HTMLElement,
  beforeRelease?: () => void,
) {
  const from = source().getBoundingClientRect();
  const x = from.x + 40;
  const targetY = () => target().getBoundingClientRect().top + 4;
  await act(() => {
    source().firstElementChild!.dispatchEvent(pointer("pointerdown", x, from.y + 10));
    document.dispatchEvent(pointer("pointermove", x, from.y + 20));
  });
  for (const step of [0.25, 0.5, 0.75, 1, 1]) {
    const y = from.y + 20 + (targetY() - from.y - 20) * step;
    await act(() => document.dispatchEvent(pointer("pointermove", x, y)));
  }
  const releaseY = targetY();
  if (beforeRelease) await act(beforeRelease);
  await act(() => document.dispatchEvent(pointer("pointerup", x, releaseY)));
}

async function mountSidebar(stack: AsyncDisposableStack, threads: readonly FakeThread[]) {
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  const screen = await render(<AppRoot router={router} />, { router: false });
  for (const thread of threads) {
    await expect
      .element(page.getByRole("button", { name: new RegExp(`^${thread.title}`) }).first())
      .toBeVisible();
  }
  return { [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
}

interface Fixture {
  readonly group: SidebarList["group"];
  readonly order: "fixed" | "recency";
  /** Puts the threads in a folder, with a fourth outside it. */
  readonly inFolder?: boolean;
  /** Puts the first thread in a second folder too. */
  readonly inSecondFolder?: boolean;
  /** Runs the last thread on another model, so Model shows two sections. */
  readonly otherModel?: boolean;
  /** Labels each thread, by position. */
  readonly tags?: ReadonlyArray<readonly string[]>;
  /** Says an agent added this label, wherever a thread has it. */
  readonly agentLabel?: string;
  /** Leaves out the operate grant, which group edits need. */
  readonly readOnly?: boolean;
  /** When the user last wrote to each thread, by position, as days of a month. */
  readonly wroteOn?: readonly number[];
  /** Pins the thread outside the folder. */
  readonly pinnedOutside?: boolean;
  /** Makes the server refuse group edits. */
  readonly refusesGroupEdits?: boolean;
}

async function setup(stack: AsyncDisposableStack, fixture: Fixture) {
  const base = threadWithHistory("alpha", 1);
  const otherModel = { ...base.modelSelection!, model: "gpt-5.4-mini" };
  const threads = ["alpha", "bravo", "charlie"].map((name, index) => {
    const thread = threadWithHistory(
      name,
      1,
      fixture.otherModel && index === 2 ? otherModel : base.modelSelection,
    );
    const day = fixture.wroteOn?.[index];
    if (day !== undefined) {
      const latestUserAuthoredMessageAt = DateTime.makeUnsafe(Date.UTC(2027, 0, day));
      return { ...thread, shell: { latestUserAuthoredMessageAt } };
    }
    const tags = fixture.tags?.[index];
    if (tags === undefined) return thread;
    const agentTags = tags
      .filter((tag) => tag === fixture.agentLabel)
      .map((tag) => ({ tag, at: "2026-01-01T00:00:00.000Z" }));
    const tagged: FakeThread = { ...thread, shell: { tags: [...tags], agentTags } };
    return tagged;
  });
  const outside: FakeThread = {
    ...threadWithHistory("delta", 1),
    ...(fixture.pinnedOutside
      ? { shell: { pinnedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z") } }
      : {}),
  };
  const now = IsoDateTime.make("2026-01-01T00:00:00.000Z");
  const groupId = GroupId.make("5b0d4f0e-2f63-4d8e-9a55-1b2f3c4d5e6f");
  let snapshot: GroupProjection = fixture.inFolder
    ? {
        sequence: 1,
        groups: [
          {
            id: groupId,
            name: "Demo",
            homeProject: { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
            parentId: null,
            kind: "group",
            notes: "",
            notesEditedAt: null,
            order: 0,
            status: null,
            statusChangedAt: null,
            leadThread: null,
            briefRef: null,
            trackerLinks: [],
            createdAt: now,
            updatedAt: now,
          },
        ],
        memberships: threads.map((thread, order) => ({
          id: GroupMembershipId.make(randomUUID()),
          groupId,
          thread: scopeThreadRef(ENVIRONMENT_ID, thread.id),
          relation: "member" as const,
          order,
          addedBy: { kind: "user" as const },
          createdAt: now,
          updatedAt: now,
        })),
      }
    : { sequence: 0, groups: [], memberships: [] };
  if (fixture.inSecondFolder) {
    const second = GroupId.make("7c1e5a10-3a74-4e9f-8b66-2c3a4d5e6f70");
    const [folder, membership] = [snapshot.groups[0]!, snapshot.memberships[0]!];
    snapshot = {
      ...snapshot,
      groups: [folder, { ...folder, id: second, name: "Second", order: 1 }],
      memberships: [
        ...snapshot.memberships,
        { ...membership, id: GroupMembershipId.make(randomUUID()), groupId: second },
      ],
    };
  }
  const groupCommands = vi.fn();
  stack.use(
    installFakeEnvironment(fixture.inFolder ? [...threads, outside] : threads, {
      acceptCommands: true,
      ...(fixture.readOnly
        ? {
            scopes: AuthStandardClientScopes.filter(
              (scope) => scope !== AuthOrchestrationOperateScope,
            ),
          }
        : {}),
      groups: {
        snapshot,
        importGroups: () => snapshot,
        dispatch: ({ commands }) => {
          groupCommands(commands);
          if (fixture.refusesGroupEdits) throw new Error("Refused");
          return snapshot;
        },
      },
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarList: { ...DEFAULT_SIDEBAR_LIST, group: fixture.group, order: fixture.order },
  });
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(viewport.width, viewport.height));
  await page.viewport(1440, 900);
  stack.use(runningClock());
  stack.defer(() => {
    document.dispatchEvent(pointer("pointerup", -100, 100));
  });
  const byTitle = (title: string | undefined) => threads.find((thread) => thread.title === title)!;
  return { threads, outside, groupId, byTitle, groupCommands };
}

it.each(
  (["arcs", "none", "project", "computer", "provider", "model", "label"] as const).flatMap(
    (group) => [
      { group, inFolder: false },
      { group, inFolder: true },
    ],
  ),
)("keeps a dragged thread where it lands: $group, in a folder: $inFolder", async (view) => {
  await using stack = new AsyncDisposableStack();
  const { threads, byTitle, groupCommands } = await setup(stack, { ...view, order: "fixed" });
  let expected: string[];
  {
    await using _sidebar = await mountSidebar(stack, threads);
    const before = shownOrder(threads);
    await dragAbove(byTitle(before.at(-1)), byTitle(before[0]));
    expected = [before.at(-1)!, ...before.slice(0, -1)];
    await vi.waitFor(() => expect(shownOrder(threads)).toEqual(expected));
  }
  await using _again = await mountSidebar(stack, threads);
  expect(shownOrder(threads)).toEqual(expected);
  // A reorder is the sidebar's own order: no pin, and no group membership change.
  expect(threadCommands()).toEqual([]);
  expect(groupCommands).not.toHaveBeenCalled();
});

it("keeps a thread in its own Model section under Fixed order", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads, byTitle } = await setup(stack, {
    group: "model",
    order: "fixed",
    otherModel: true,
  });
  await using _sidebar = await mountSidebar(stack, threads);
  const before = shownOrder(threads);
  const charlie = threads[2]!;
  const otherSection = before.filter((title) => title !== charlie.title);
  await dragAbove(charlie, byTitle(otherSection[0]));
  expect(shownOrder(threads)).toEqual(before);
  await dragAbove(byTitle(otherSection[1]), byTitle(otherSection[0]));
  await vi.waitFor(() =>
    expect(shownOrder(threads).filter((title) => title !== charlie.title)).toEqual([
      otherSection[1],
      otherSection[0],
    ]),
  );
});

it("sorts once by recency, and gives the order from before back", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads, outside, groupId, byTitle } = await setup(stack, {
    group: "arcs",
    order: "fixed",
    inFolder: true,
    wroteOn: [1, 2, 3],
  });
  const all = [...threads, outside];
  const [oldest, middle, latest] = threads.map(({ title }) => title);
  // The thread outside sits above the folder, where the user put it.
  __setClientSettingsForTests({
    ...getClientSettings(),
    sidebarThreadOrder: all.map(keyOf),
    sidebarArcOrder: [keyOf(outside), groupId],
  });
  await using _sidebar = await mountSidebar(stack, all);
  const before = [outside.title, oldest, middle, latest];
  const undo = page.getByRole("button", { name: /undo/i });
  expect(shownOrder(all)).toEqual(before);

  await choose("Thread list options");
  await choose("Sort threads by recency");
  await vi.waitFor(() => expect(shownOrder(all)).toEqual([outside.title, latest, middle, oldest]));
  await userEvent.click(undo);
  await vi.waitFor(() => expect(shownOrder(all)).toEqual(before));

  // The click outside closed the options.
  await choose("Thread list options");
  await choose("Sort everything by recency");
  const sorted = [latest, middle, oldest, outside.title];
  await vi.waitFor(() => expect(shownOrder(all)).toEqual(sorted));
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await vi.waitFor(() => expect(shownOrder(all)).toEqual(before));

  await choose("Sort everything by recency");
  await vi.waitFor(() => expect(shownOrder(all)).toEqual(sorted));
  // Undo must not take back what the user moves by hand.
  await dragAbove(byTitle(oldest), byTitle(latest));
  await vi.waitFor(() => expect(shownOrder(all)).toEqual([oldest, latest, middle, outside.title]));
  await expect.element(undo).not.toBeInTheDocument();
  await choose("Recency");
  await vi.waitFor(() => expect(shownOrder(all)).toEqual(sorted));
  await expect
    .element(page.getByRole("button", { name: "Sort threads by recency" }))
    .not.toBeInTheDocument();
});

it("holds the folders while threads follow recency, and keeps the hand order for Fixed", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads, outside, groupId, byTitle, groupCommands } = await setup(stack, {
    group: "arcs",
    order: "fixed",
    inFolder: true,
    wroteOn: [1, 2, 3],
  });
  const all = [...threads, outside];
  const [oldest, middle, latest] = threads.map(({ title }) => title);
  __setClientSettingsForTests({
    ...getClientSettings(),
    sidebarThreadOrder: all.map(keyOf),
    sidebarArcOrder: [keyOf(outside), groupId],
  });
  await using _sidebar = await mountSidebar(stack, all);
  const byHand = [outside.title, oldest, middle, latest];
  const followed = [outside.title, latest, middle, oldest];
  expect(shownOrder(all)).toEqual(byHand);
  await choose("Thread list options");
  await choose("Fixed folders");
  await vi.waitFor(() => expect(shownOrder(all)).toEqual(followed));
  // Recency decides the place in a folder, so a drop there changes nothing.
  await dragAbove(byTitle(oldest), byTitle(latest));
  expect(shownOrder(all)).toEqual(followed);
  expect(groupCommands).not.toHaveBeenCalled();

  const folder = page
    .getByTestId("sidebar-area-heading")
    .getByRole("button", { name: "Demo", exact: true });
  await userEvent.click(folder, { button: "right" });
  await userEvent.click(page.getByText("Move folder up", { exact: true }));
  await vi.waitFor(() => expect(shownOrder(all)).toEqual([latest, middle, oldest, outside.title]));
  await dragAbove(outside, byTitle(middle));
  await vi.waitFor(() =>
    expect(groupCommands).toHaveBeenCalledWith([
      expect.objectContaining({ type: "membership.add", groupId, threadId: outside.id }),
    ]),
  );
  await choose("Fixed");
  await vi.waitFor(() => expect(shownOrder(all)).toEqual([oldest, middle, latest, outside.title]));
});

it("leaves Ungrouped in send order when dragged under Recency", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads, byTitle } = await setup(stack, { group: "none", order: "recency" });
  let before: string[];
  {
    await using _sidebar = await mountSidebar(stack, threads);
    before = shownOrder(threads);
    // The middle row, since the top edge of Active is a drop onto Pinned.
    await dragAbove(byTitle(before.at(-1)), byTitle(before[1]));
  }
  await using _again = await mountSidebar(stack, threads);
  expect(shownOrder(threads)).toEqual(before);
  expect(threadCommands()).toEqual([]);
});

it("lists each thread once under the headings the user chooses and orders", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads } = await setup(stack, {
    group: "label",
    order: "fixed",
    tags: [["api", "web", "slow"], ["web"], ["old"]],
  });
  await using _sidebar = await mountSidebar(stack, threads);
  const [both, web, old] = threads as [FakeThread, FakeThread, FakeThread];
  const sections = () =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "[data-sidebar-group-header^='label:'], [data-sidebar-group-header='unlabeled']",
      ),
    ].map((heading) => {
      const id = heading.dataset.sidebarGroupHeader!;
      return [id, ...sectionOrder(threads, id)];
    });
  expect(sections()).toEqual([
    ["label:api", both.title],
    ["label:old", old.title],
    ["label:web", web.title],
  ]);
  // The heading says one label; the row keeps the others, and its name says them all.
  const row = page.getByRole("button", { name: /Labels: api, web, slow$/ });
  await expect.element(row).toBeVisible();
  expect(
    [...row.element().querySelectorAll("[aria-label^='Label: ']")].map((mark) =>
      mark.getAttribute("aria-label"),
    ),
  ).toEqual(["Label: web", "Label: slow"]);
  const colors = getClientSettings().threadLabelColors;
  expect(new Set(["api", "old", "slow", "web"].map((label) => colors[label])).size).toBe(4);

  await choose("Thread list options");
  await choose("All labels");
  await page.getByRole("menuitemcheckbox", { name: "api" }).click();
  await page.getByRole("menuitemcheckbox", { name: "web" }).click();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() =>
    expect(sections()).toEqual([
      ["label:api", both.title],
      ["label:web", web.title],
      ["unlabeled", old.title],
    ]),
  );
  await choose("Move web up");
  await vi.waitFor(() =>
    expect(sections()).toEqual([
      ["label:web", ...sectionOrder(threads, "label:web")],
      ["unlabeled", old.title],
    ]),
  );
  expect(sectionOrder(threads, "label:web").toSorted()).toEqual([both.title, web.title].toSorted());
  // A saved view brings its headings back.
  await choose("Save view");
  await page.getByRole("textbox", { name: "Name of the view" }).fill("Web first");
  await choose("Save");
  await choose("Remove web from the headings");
  await vi.waitFor(() => expect(sections()[0]).toEqual(["label:api", both.title]));
  await choose("Web first, changed");
  await vi.waitFor(() => expect(sections()[0]![0]).toBe("label:web"));
  expect(getClientSettings().threadLabelColors).toEqual(colors);
  expect(threadCommands()).toEqual([]);
});

it("makes an agent's label the user's when they add it, and removes it at one click", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads } = await setup(stack, {
    group: "none",
    order: "fixed",
    tags: [["api", "web"]],
    agentLabel: "api",
  });
  await using _sidebar = await mountSidebar(stack, threads);
  await page.getByRole("button", { name: /^Thread alpha/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Labels", exact: true }).click();
  await expect
    .element(page.getByRole("menuitemcheckbox", { name: "api" }))
    .toHaveAccessibleDescription(/^Added by /);
  await userEvent.hover(document.querySelector('[data-agent-label="api"]')!);
  await expect.element(page.getByText("Set by an agent")).toBeVisible();
  await page.getByRole("menuitem", { name: "New label…" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit labels" });
  const name = dialog.getByRole("textbox", { name: "New label" });
  const add = dialog.getByRole("button", { name: "Add", exact: true });
  const sent = () =>
    threadCommands().flatMap((command) =>
      command.type === "thread.tag.set" ? [[command.tag, command.tagged]] : [],
    );
  // The user's own label is already what adding it would make it.
  await name.fill("web");
  await expect.element(add).toBeDisabled();
  await name.fill("api");
  await add.click();
  await vi.waitFor(() => expect(sent()).toEqual([["api", true]]));
  await dialog.getByRole("button", { name: "api", exact: true }).click();
  await vi.waitFor(() =>
    expect(sent()).toEqual([
      ["api", true],
      ["api", false],
    ]),
  );
});

it("filters the list by a value of the thread from its menu, and hides it with Ctrl", async () => {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => localStorage.removeItem("weave:sidebar:hidden-filter"));
  const { threads } = await setup(stack, { group: "none", order: "fixed", tags: [["web"]] });
  await using _sidebar = await mountSidebar(stack, threads);
  const all = shownOrder(threads);
  const tagged = threads[0]!.title;
  const chooseLabel = async (name: RegExp, held: { modifiers?: ["ControlOrMeta"] } = {}) => {
    await page.getByRole("button", { name: new RegExp(`^${tagged}`) }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Filter by" }).click();
    await page.getByRole("menuitem", { name }).click(held);
  };
  await chooseLabel(/^Label, web$/);
  await vi.waitFor(() => expect(shownOrder(threads)).toEqual([tagged]));
  await chooseLabel(/^Label, web, shown only$/);
  await vi.waitFor(() => expect(shownOrder(threads)).toEqual(all));
  await chooseLabel(/^Label, web$/, { modifiers: ["ControlOrMeta"] });
  await vi.waitFor(() => expect(shownOrder(threads)).toEqual(all.filter((it) => it !== tagged)));
});

it("reorders Ungrouped under Fixed order without the grant group edits need", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads, byTitle, groupCommands } = await setup(stack, {
    group: "none",
    order: "fixed",
    readOnly: true,
  });
  await using _sidebar = await mountSidebar(stack, threads);
  const before = shownOrder(threads);
  await dragAbove(byTitle(before.at(-1)), byTitle(before[0]));
  await vi.waitFor(() =>
    expect(shownOrder(threads)).toEqual([before.at(-1), ...before.slice(0, -1)]),
  );
  expect(groupCommands).not.toHaveBeenCalled();
});

async function choose(name: string) {
  await page.getByRole("button", { name, exact: true }).click();
}

it("keeps the hand order while Recency is on", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads, byTitle } = await setup(stack, { group: "none", order: "fixed" });
  await using _sidebar = await mountSidebar(stack, threads);
  const before = shownOrder(threads);
  await dragAbove(byTitle(before.at(-1)), byTitle(before[0]));
  const byHand = [before.at(-1), ...before.slice(0, -1)];
  await vi.waitFor(() => expect(shownOrder(threads)).toEqual(byHand));

  await choose("Thread list options");
  await choose("Recency");
  await vi.waitFor(() => expect(shownOrder(threads)).not.toEqual(byHand));
  await choose("Fixed");
  await vi.waitFor(() => expect(shownOrder(threads)).toEqual(byHand));
});

it("keeps the places of threads a filter hides when new threads are sent elsewhere", async () => {
  await using stack = new AsyncDisposableStack();
  const filterKey = "weave:sidebar:label-filter";
  stack.defer(() => localStorage.removeItem(filterKey));
  const { threads, byTitle } = await setup(stack, {
    group: "none",
    order: "fixed",
    tags: [["api"], ["api"], ["web"]],
  });
  let byHand: string[];
  {
    await using _sidebar = await mountSidebar(stack, threads);
    const before = shownOrder(threads);
    await dragAbove(byTitle(before.at(-1)), byTitle(before[0]));
    byHand = [before.at(-1)!, ...before.slice(0, -1)];
    await vi.waitFor(() => expect(shownOrder(threads)).toEqual(byHand));
  }
  localStorage.setItem(filterKey, JSON.stringify("web"));
  {
    await using _filtered = await mountSidebar(
      stack,
      threads.filter((thread) => thread.title === byHand[0]),
    );
    expect(shownOrder(threads)).toEqual([byHand[0]]);
    await choose("Thread list options");
    await choose("Top");
  }
  localStorage.removeItem(filterKey);
  await using _again = await mountSidebar(stack, threads);
  expect(shownOrder(threads)).toEqual(byHand);
});

const placedBy = (threads: readonly FakeThread[]) => {
  const keys = new Map(threads.map((thread) => [keyOf(thread), thread.title] as const));
  return (getClientSettings().sidebarThreadOrder ?? []).flatMap((key) => keys.get(key) ?? []);
};

it("puts a pinned thread in the folder and place it is dropped on", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads, outside, groupId, groupCommands } = await setup(stack, {
    group: "arcs",
    order: "fixed",
    inFolder: true,
    pinnedOutside: true,
  });
  await using _sidebar = await mountSidebar(stack, [...threads, outside]);
  await dragAbove(outside, threads[1]!);
  await vi.waitFor(() =>
    expect(groupCommands).toHaveBeenLastCalledWith([
      { type: "membership.add", groupId, threadId: outside.id },
    ]),
  );
  expect(threadCommands()).toContainEqual(
    expect.objectContaining({ type: "thread.unpin", threadId: outside.id }),
  );
  await vi.waitFor(() =>
    expect(placedBy([...threads, outside])).toEqual(
      ["alpha", "delta", "bravo", "charlie"].map((name) => `Thread ${name}`),
    ),
  );
});

it("keeps a thread in both its folders when it is dragged out of one", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads, outside, groupCommands } = await setup(stack, {
    group: "none",
    order: "recency",
    inFolder: true,
    inSecondFolder: true,
  });
  await using _sidebar = await mountSidebar(stack, [...threads, outside]);
  await dragAbove(threads[0]!, outside);
  expect(groupCommands).not.toHaveBeenCalled();
  // A thread in one folder still leaves it.
  await dragAbove(threads[1]!, outside);
  await vi.waitFor(() => expect(groupCommands).toHaveBeenCalledTimes(1));
});

it("changes no order when the server refuses the move to a folder", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads, outside, groupCommands } = await setup(stack, {
    group: "arcs",
    order: "fixed",
    inFolder: true,
    refusesGroupEdits: true,
  });
  await using _sidebar = await mountSidebar(stack, [...threads, outside]);
  await dragAbove(outside, threads[1]!);
  await expect.element(page.getByText("Could not update the folder or arc")).toBeVisible();
  expect(groupCommands).toHaveBeenCalledTimes(1);
  expect(getClientSettings().sidebarThreadOrder).toBeUndefined();
  expect(getClientSettings().sidebarArcOrder).toBeUndefined();
});

it.each(["target", "source"] as const)(
  "changes nothing when the %s closes under a drag",
  async (closes) => {
    await using stack = new AsyncDisposableStack();
    const { threads, outside, groupId, groupCommands } = await setup(stack, {
      group: "arcs",
      order: "fixed",
      inFolder: true,
    });
    await using _sidebar = await mountSidebar(stack, [...threads, outside]);
    const [moved, over] = closes === "target" ? [outside, threads[2]!] : [threads[2]!, threads[0]!];
    await dragRowAbove(
      () => rowOf(moved)!,
      () => rowOf(over)!,
      () => updateSidebarSetting("sidebarClosedArcs", () => [groupId]),
    );
    await vi.waitFor(() => expect(rowOf(threads[0]!)).toBeNull());
    expect(groupCommands).not.toHaveBeenCalled();
    expect(getClientSettings().sidebarThreadOrder).toBeUndefined();
    expect(getClientSettings().sidebarArcOrder).toBeUndefined();
  },
);
