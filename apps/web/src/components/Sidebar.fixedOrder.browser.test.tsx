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
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
// The drop indicator is positioned from measured layout, which needs the app's styles.
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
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

const STORAGE_KEYS = [
  "weave:sidebar:group-by",
  "weave:sidebar:thread-order",
  "weave:sidebar:group-presentation:v1",
  "weave:sidebar:thread-groups:v1",
  "weave:sidebar:group-by-collapsed",
];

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

async function dragRowAbove(source: () => HTMLElement, target: () => HTMLElement) {
  // The shift guard ignores presses on rows that moved in the last 500ms; rows that settled after
  // the clock was frozen would count as just moved.
  vi.mocked(performance.now).mockReturnValue(performance.now() + 1e9);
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
  await act(() => document.dispatchEvent(pointer("pointerup", x, targetY())));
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
  readonly groupBy: string;
  readonly order: "fixed" | "recency";
  /** Puts a fourth thread in a named group, so Ungrouped sits beside a group. */
  readonly withGroup?: boolean;
  /** Runs the last thread on another model, so Model shows two sections. */
  readonly otherModel?: boolean;
  /** Labels each thread, by position. */
  readonly tags?: ReadonlyArray<readonly string[]>;
  /** Leaves out the operate grant, which group edits need. */
  readonly readOnly?: boolean;
}

async function setup(stack: AsyncDisposableStack, fixture: Fixture) {
  const saved = STORAGE_KEYS.map((key) => [key, localStorage.getItem(key)] as const);
  stack.defer(() => {
    for (const [key, value] of saved) {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
  });
  for (const key of STORAGE_KEYS) localStorage.removeItem(key);
  localStorage.setItem("weave:sidebar:group-by", JSON.stringify(fixture.groupBy));
  localStorage.setItem("weave:sidebar:thread-order", JSON.stringify(fixture.order));
  const base = threadWithHistory("alpha", 1);
  const otherModel = { ...base.modelSelection!, model: "gpt-5.4-mini" };
  const threads = ["alpha", "bravo", "charlie"].map((name, index) => {
    const thread = threadWithHistory(
      name,
      1,
      fixture.otherModel && index === 2 ? otherModel : base.modelSelection,
    );
    const tags = fixture.tags?.[index];
    if (tags === undefined) return thread;
    const tagged: FakeThread = { ...thread, shell: { tags: [...tags] } };
    return tagged;
  });
  const grouped = threadWithHistory("delta", 1);
  const now = IsoDateTime.make("2026-01-01T00:00:00.000Z");
  const groupId = GroupId.make("5b0d4f0e-2f63-4d8e-9a55-1b2f3c4d5e6f");
  const snapshot: GroupProjection = fixture.withGroup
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
        memberships: [
          {
            id: GroupMembershipId.make("0c6f1f53-6a3b-4c51-8f3e-2d9b7a1c0e42"),
            groupId,
            thread: scopeThreadRef(ENVIRONMENT_ID, grouped.id),
            relation: "member",
            order: 0,
            addedBy: { kind: "user" },
            createdAt: now,
            updatedAt: now,
          },
        ],
      }
    : { sequence: 0, groups: [], memberships: [] };
  const groupCommands = vi.fn();
  stack.use(
    installFakeEnvironment(fixture.withGroup ? [...threads, grouped] : threads, {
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
          return snapshot;
        },
      },
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(viewport.width, viewport.height));
  await page.viewport(1440, 900);
  // The shift guard ignores presses on rows that moved in the last 500ms, as these did on load.
  stack.use(vi.spyOn(performance, "now").mockReturnValue(1e12));
  stack.defer(() => {
    document.dispatchEvent(pointer("pointerup", -100, 100));
  });
  const byTitle = (title: string | undefined) => threads.find((thread) => thread.title === title)!;
  return { threads, byTitle, groupCommands };
}

it.each([
  { view: "Ungrouped", groupBy: "none" },
  { view: "Named without groups", groupBy: "named" },
  { view: "Named beside a group", groupBy: "named", withGroup: true },
  { view: "Project", groupBy: "project" },
  { view: "Computer", groupBy: "computer" },
  { view: "Provider", groupBy: "provider" },
  { view: "Model", groupBy: "model" },
  { view: "Label", groupBy: "label" },
])("keeps a dragged thread where it lands under Fixed order: $view", async (view) => {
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
    groupBy: "model",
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

it("leaves Ungrouped in send order when dragged under Recency", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads, byTitle } = await setup(stack, { groupBy: "none", order: "recency" });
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

it("reorders a label's second copy of a thread inside that label under Fixed order", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads } = await setup(stack, {
    groupBy: "label",
    order: "fixed",
    tags: [["api", "web"], ["web"], ["web"]],
  });
  await using _sidebar = await mountSidebar(stack, threads);
  const web = "label:web";
  const before = sectionOrder(threads, web);
  expect(before).toHaveLength(3);
  const [first, second, third] = before.map((title) =>
    threads.find((thread) => thread.title === title)!,
  ) as [FakeThread, FakeThread, FakeThread];
  // The first thread also shows under api, so its row here is the second copy.
  expect(rowIn(first, "label:api")).not.toBeNull();
  await dragRowAbove(
    () => rowIn(first, web)!,
    () => rowIn(third, web)!,
  );
  await vi.waitFor(() =>
    expect(sectionOrder(threads, web)).toEqual([second.title, first.title, third.title]),
  );
  expect(threadCommands()).toEqual([]);
});

it("reorders Ungrouped under Fixed order without the grant group edits need", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads, byTitle, groupCommands } = await setup(stack, {
    groupBy: "none",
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
