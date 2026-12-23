import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  AuthStandardClientScopes,
  GroupId,
  GroupMembershipId,
  type GroupProjection,
  IsoDateTime,
  RuntimeRequestId,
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
import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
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
  } = {},
) {
  await page.viewport(1440, 900);
  const lead: FakeThread = {
    ...threadWithHistory("lead", 1),
    shell: {
      ...(options.pinnedLead ? { pinnedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z") } : {}),
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("lead-request"),
        kind: "user_input",
        createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
      },
    },
  };
  const loose = threadWithHistory("loose", 1);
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
    createdAt: now,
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
    installFakeEnvironment([lead, loose], {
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
  return { lead, loose, router, arcs, folder, groupCommands };
}

it("lists a thread under one of its arcs, names the others, and opens it from what it needs", async () => {
  await using stack = new AsyncDisposableStack();
  const { lead, loose, router } = await mountArcs(stack, { fields: { closedNeed: true } });
  const headings = page.getByTestId("sidebar-arc-heading");
  const rowUnder = (name: string) => {
    const heading = [...document.querySelectorAll('[data-testid="sidebar-arc-heading"]')].find(
      (item) => item.querySelector("button")?.textContent === name,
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

  // Closed, the arc says what its thread needs, and choosing that opens the thread.
  const need = page.getByRole("button", { name: "Waiting for your answer", exact: true });
  await expect.element(need).not.toBeInTheDocument();
  await act(() =>
    (
      page.getByRole("button", { name: "Second led arc", exact: true }).element() as HTMLElement
    ).click(),
  );
  await expect.element(need).toBeVisible();
  await act(() => (need.element() as HTMLElement).click());
  await expect.poll(() => router.state.location.pathname).toContain(lead.id);
});

it("shows a blocked goal on its thread's row, and on the arc once no row or symbol does", async () => {
  await using stack = new AsyncDisposableStack();
  const { loose } = await mountArcs(stack, { blockedGoal: "with thread" });
  const row = page.getByTestId("sidebar-row-quiet").filter({ hasText: "Waits for the app store" });
  await expect.element(row).toBeVisible();
  expect(row.element().closest("[data-thread-item]")!.getAttribute("data-thread-item")).toContain(
    loose.id,
  );
  await expect
    .element(row.getByRole("img", { name: "Blocked: Waits for the app store" }))
    .toBeVisible();
  const arc = page
    .getByTestId("sidebar-arc-heading")
    .getByRole("button", { name: "Led arc", exact: true });
  await act(() => (arc.element() as HTMLElement).click());
  await expect
    .element(page.getByRole("button", { name: /^Open Thread loose, blocked/ }))
    .toBeVisible();
});

it("marks an arc whose blocked goal has no thread", async () => {
  await using stack = new AsyncDisposableStack();
  await mountArcs(stack, { blockedGoal: "alone" });
  await expect
    .element(page.getByTestId("sidebar-arc-heading").getByRole("img", { name: "1 blocked goal" }))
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
  await expect.poll(() => listing()?.querySelector("button")?.textContent).toBe("Led arc");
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
