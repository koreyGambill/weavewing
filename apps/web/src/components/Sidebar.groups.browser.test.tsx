import * as DateTime from "effect/DateTime";
import { createMemoryHistory } from "@tanstack/react-router";
import { flushSync } from "react-dom";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  AuthStandardClientScopes,
  GroupId,
  ProjectId,
  RuntimeRequestId,
  GroupMembershipId,
  IsoDateTime,
  type GroupProjection,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { randomUUID } from "~/lib/utils";
import { readBrowserClientSettings } from "~/clientPersistenceStorage";
import { useToolSidebarStore } from "~/toolSidebarStore";
import { executeAtomQuery } from "@weave/client-runtime/state/runtime";
import { openCommandPalette } from "~/commandPaletteBus";
import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
// The drop indicator is positioned from measured layout, which needs the app's styles.
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession } from "~/state/session";
import { getRouter } from "~/router";
import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
  type FakeDriver,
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

async function mountGroupsFixture(
  stack: AsyncDisposableStack,
  options: {
    spanProjects?: boolean;
    leadInitiative?: boolean;
    emptyInitiative?: boolean;
  } = {},
) {
  const { spanProjects, leadInitiative, emptyInitiative } = options;
  function resetTools() {
    useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
    useToolSidebarStore.persist.clearStorage();
  }
  resetTools();
  stack.defer(resetTools);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(viewport.width, viewport.height));
  await page.viewport(1440, 900);
  const grouped = threadWithHistory("grouped", 1);
  const otherProject = ProjectId.make("another-project");
  const pendingShell = {
    branch: "main",
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("question"),
      kind: "user_input" as const,
      createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
    },
  };
  const loose = {
    ...threadWithHistory("loose", 1),
    ...(spanProjects ? { projectId: otherProject, shell: pendingShell } : {}),
  };
  const now = IsoDateTime.make("2026-01-01T00:00:00.000Z");
  const goalId = GroupId.make("86b733ac-ece5-4565-9c7c-bf1ca5b6fdce");
  const secondGroupId = GroupId.make("02c97ad2-d496-4c28-9929-a4129344dd46");
  const membership = (groupId: GroupId, thread: typeof grouped, order: number) => ({
    id: GroupMembershipId.make(randomUUID()),
    groupId,
    thread: scopeThreadRef(ENVIRONMENT_ID, thread.id),
    relation: "member" as const,
    order,
    addedBy: { kind: "user" as const },
    createdAt: now,
    updatedAt: now,
  });
  const group = (id: GroupId, name: string) => ({
    id,
    name,
    homeProject: { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
    parentId: null,
    kind: "group" as const,
    notes: "",
    notesEditedAt: null,
    order: name === "Demo" ? 0 : 1,
    status: null,
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: now,
    updatedAt: now,
  });
  let snapshot: GroupProjection = { sequence: 0, groups: [], memberships: [] };
  const imported = vi.fn((id: GroupId) => {
    snapshot = {
      sequence: 1,
      groups: [
        group(id, "Demo"),
        {
          ...group(secondGroupId, "Also here"),
          kind: "initiative",
          status: "active",
          statusChangedAt: now,
          leadThread: leadInitiative ? scopeThreadRef(ENVIRONMENT_ID, grouped.id) : null,
        },
        ...(emptyInitiative
          ? [
              {
                ...group(GroupId.make(randomUUID()), "Empty initiative"),
                kind: "initiative" as const,
                status: "active" as const,
              },
            ]
          : []),
        { ...group(goalId, "Finish rollout"), kind: "goal", parentId: secondGroupId },
        {
          ...group(GroupId.make(randomUUID()), "Closed rollout"),
          kind: "goal",
          parentId: secondGroupId,
          status: "done",
        },
        {
          ...group(GroupId.make(randomUUID()), "Dropped rollout"),
          kind: "goal",
          parentId: secondGroupId,
          status: "dropped",
        },
      ],
      memberships: [
        membership(id, grouped, 0),
        membership(secondGroupId, grouped, 0),
        ...(spanProjects
          ? [membership(secondGroupId, loose, 1), membership(goalId, loose, 0)]
          : []),
      ],
    };
    return snapshot;
  });
  const mutations = vi.fn();
  const scopes = [...AuthStandardClientScopes];
  stack.use(
    installFakeEnvironment([grouped, loose], {
      acceptCommands: true,
      ...(spanProjects ? { extraProjects: [{ id: otherProject, title: "Another project" }] } : {}),
      scopes,
      groups: {
        snapshot,
        importGroups: ({ groups }) => imported(groups[0]!.groupId),
        dispatch: ({ commands }) => {
          if (
            commands.some(
              (command) => command.type === "group.create" && command.name === "Rejected group",
            )
          ) {
            throw new Error("Group name rejected");
          }
          mutations(commands);
          let members = [...snapshot.memberships];
          const groups = [...snapshot.groups];
          for (const command of commands) {
            if (command.type === "group.set-status" || command.type === "group.set-kind") {
              const index = groups.findIndex((record) => record.id === command.groupId);
              const record = groups[index]!;
              groups[index] =
                command.type === "group.set-status"
                  ? { ...record, status: command.status }
                  : { ...record, kind: command.kind, status: null };
              continue;
            }
            if (command.type === "group.create") {
              groups.push({
                ...group(command.groupId, command.name),
                kind: command.kind ?? "group",
                status: command.kind === "initiative" ? "active" : null,
              });
              continue;
            }
            if (
              command.type !== "membership.add" &&
              command.type !== "membership.reorder" &&
              command.type !== "membership.remove"
            )
              continue;
            const thread = command.threadId === loose.id ? loose : grouped;
            members = members.filter(
              (entry) =>
                entry.groupId !== command.groupId || entry.thread.threadId !== command.threadId,
            );
            if (command.type !== "membership.remove") {
              members.push(membership(command.groupId, thread, command.order ?? members.length));
            }
          }
          snapshot = { ...snapshot, sequence: snapshot.sequence + 1, groups, memberships: members };
          return snapshot;
        },
      },
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const keyOf = (thread: typeof grouped) =>
    scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  const storageKey = "weave:sidebar:thread-groups:v1";
  localStorage.setItem(
    storageKey,
    JSON.stringify({
      groups: [{ id: "demo", name: "Demo", collapsed: false, threadKeys: [keyOf(grouped)] }],
      ungroupedOrder: [],
      ungroupedCollapsed: false,
    }),
  );
  const clientSettingsKey = "weave:client-settings:v1";
  const savedClientSettings = localStorage.getItem(clientSettingsKey);
  const groupByKey = "weave:sidebar:group-by";
  const savedGroupBy = localStorage.getItem(groupByKey);
  localStorage.setItem(groupByKey, JSON.stringify("named"));
  stack.defer(() => {
    localStorage.removeItem(storageKey);
    localStorage.removeItem(`weave:sidebar:groups-import:v1:${ENVIRONMENT_ID}`);
    localStorage.removeItem("weave:sidebar:group-presentation:v1");
    if (savedClientSettings === null) localStorage.removeItem(clientSettingsKey);
    else localStorage.setItem(clientSettingsKey, savedClientSettings);
    if (savedGroupBy === null) localStorage.removeItem(groupByKey);
    else localStorage.setItem(groupByKey, savedGroupBy);
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${grouped.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  const otherHeader = page
    .getByTestId("sidebar-thread-group")
    .filter({ hasText: "Also here" })
    .getByRole("button", { name: /Also here(?! group actions)/ });
  return {
    grouped,
    loose,
    keyOf,
    storageKey,
    imported,
    mutations,
    getSnapshot: () => snapshot,
    otherHeader,
    router,
    scopes,
    secondGroupId,
  };
}

async function openGroupActions(name: string) {
  const actions = page.getByRole("button", { name: `${name} group actions`, exact: true });
  await expect.element(actions).toBeInTheDocument();
  // Keyboard activation bypasses the guard for rows that just entered or moved.
  await act(() => (actions.element() as HTMLElement).focus());
  await userEvent.keyboard("{Enter}");
}

it("moves grouped threads between groups and onto Pinned", async () => {
  await using stack = new AsyncDisposableStack();
  const {
    grouped,
    loose,
    keyOf,
    storageKey,
    imported,
    mutations,
    getSnapshot,
    otherHeader,
    secondGroupId,
  } = await mountGroupsFixture(stack);
  const row = (thread: typeof grouped) =>
    document.querySelector<HTMLElement>(`li[data-thread-item="${CSS.escape(keyOf(thread))}"]`);
  const header = page.getByRole("button", { name: /^Demo(?! group actions)/ });
  await expect.element(header).toBeVisible();
  expect(imported).toHaveBeenCalledTimes(1);
  await expect.element(otherHeader).toBeVisible();
  expect(
    document.querySelectorAll(`li[data-thread-item="${CSS.escape(keyOf(grouped))}"]`),
  ).toHaveLength(2);
  await expect.element(page.getByRole("button", { name: /^Thread loose/ })).toBeVisible();
  const pointer = (type: string, x: number, y: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      isPrimary: true,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: y,
    });
  using _release = {
    [Symbol.dispose]: () => document.dispatchEvent(pointer("pointerup", -100, 100)),
  };
  // The shift guard ignores presses on rows that moved in the last 500ms, as these did on load;
  // a far-future clock puts that window behind them.
  using _clock = vi.spyOn(performance, "now").mockReturnValue(1e12);
  // Autoscroll can move the list during a drag, so targets are read where they are now.
  const centerY = (element: Element) => {
    const bounds = element.getBoundingClientRect();
    return bounds.y + bounds.height / 2;
  };
  const headerY = () => centerY(header.element());
  const startDrag = async (thread: typeof grouped, targetY: () => number) => {
    const from = row(thread)!.getBoundingClientRect();
    const x = from.x + 40;
    await act(() => {
      row(thread)!.firstElementChild!.dispatchEvent(pointer("pointerdown", x, from.y + 20));
      document.dispatchEvent(pointer("pointermove", x, from.y + 40));
    });
    // dnd-kit measures droppables after activation, so the pointer travels in steps like a hand.
    for (const step of [0.25, 0.5, 0.75, 1, 1]) {
      const y = from.y + 40 + (targetY() - from.y - 40) * step;
      await act(() => document.dispatchEvent(pointer("pointermove", x, y)));
    }
    return () => act(() => document.dispatchEvent(pointer("pointerup", x, targetY())));
  };
  const drop = await startDrag(loose, headerY);
  const indicator = page.getByTestId("sidebar-group-drop-indicator");
  expect(indicator.query()).not.toBeNull();
  // The line sits on the gap above the group's first row, where the thread will land.
  expect(
    Math.abs(
      indicator.element().getBoundingClientRect().top - row(grouped)!.getBoundingClientRect().top,
    ),
  ).toBeLessThan(2);
  await drop();
  await expect.element(indicator).not.toBeInTheDocument();
  await vi.waitFor(() => {
    expect(
      row(loose)!.compareDocumentPosition(row(grouped)!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(mutations).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ type: "membership.add", threadId: loose.id, order: 0 }),
      ]),
    );
  });
  expect(imported).toHaveBeenCalledTimes(1);
  expect(JSON.parse(localStorage.getItem(storageKey)!).groups[0].threadKeys).toEqual([
    keyOf(grouped),
  ]);

  _clock.mockReturnValue(2e12);
  const betweenGroups = await startDrag(loose, () => centerY(otherHeader.element()));
  expect(indicator.query()).not.toBeNull();
  await betweenGroups();
  await vi.waitFor(() => {
    expect(mutations).toHaveBeenCalledTimes(2);
    expect(getSnapshot().memberships.filter((entry) => entry.thread.threadId === loose.id)).toEqual(
      [expect.objectContaining({ groupId: secondGroupId, order: 0 })],
    );
  });

  // The drop moved rows, so the guard's window starts again.
  _clock.mockReturnValue(3e12);
  const pinnedTop = () =>
    document.querySelector('[data-testid="sidebar-pinned-header"]')!.getBoundingClientRect().top +
    2;
  const pinDrop = await startDrag(loose, pinnedTop);
  await expect.element(indicator).not.toBeInTheDocument();
  await pinDrop();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "thread.pin", threadId: loose.id }),
    ),
  );
  expect(mutations).toHaveBeenCalledTimes(2);

  expect(imported).toHaveBeenCalledTimes(1);
});

async function createAirfieldInitiative() {
  await act(() => openCommandPalette());
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill("New initiative");
  await palette.getByRole("option", { name: "New initiative", exact: true }).click();
  await page.getByRole("textbox", { name: "Initiative name" }).fill("Airfield");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const airfield = page.getByTestId("sidebar-thread-group").filter({ hasText: "Airfield" });
  await expect.element(airfield).toBeVisible();
  return airfield;
}

it("creates an initiative from the palette", async () => {
  await using stack = new AsyncDisposableStack();
  const { mutations } = await mountGroupsFixture(stack);
  await createAirfieldInitiative();
  expect(mutations).toHaveBeenLastCalledWith([
    expect.objectContaining({
      type: "group.create",
      kind: "initiative",
      name: "Airfield",
      homeProjectId: PROJECT_ID,
    }),
  ]);
});

it("opens an initiative from the palette and links its sidebar group to it", async () => {
  await using stack = new AsyncDisposableStack();
  const { router } = await mountGroupsFixture(stack);
  const airfield = await createAirfieldInitiative();
  await act(() => openCommandPalette());
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill("Initiatives");
  await palette.getByRole("option", { name: "Initiatives", exact: true }).click();
  await palette.getByRole("option", { name: "Airfield", exact: true }).click();
  await vi.waitFor(() => expect(router.state.location.pathname).toMatch(/^\/initiatives\//));
  expect(router.state.location.search).toMatchObject({ initiativeEnvironment: ENVIRONMENT_ID });
  await expect
    .element(airfield.getByRole("link", { name: "Open initiative Airfield" }))
    .toHaveAttribute("href", expect.stringContaining(`?initiativeEnvironment=${ENVIRONMENT_ID}`));
});

it("marks an initiative done from its group actions and reopens it from the palette", async () => {
  await using stack = new AsyncDisposableStack();
  const { mutations } = await mountGroupsFixture(stack);
  const airfield = await createAirfieldInitiative();
  await openGroupActions("Airfield");
  await expect
    .element(page.getByRole("menuitem", { name: "Open initiative", exact: true }))
    .toBeVisible();
  await page.getByRole("menuitem", { name: "Initiative status", exact: true }).click();
  await page.getByRole("menuitem", { name: "Done", exact: true }).click();
  await expect.element(airfield).not.toBeInTheDocument();

  await act(() => openCommandPalette());
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill("Done initiatives");
  await palette.getByRole("option", { name: "Done initiatives", exact: true }).click();
  await palette.getByRole("option", { name: "Reopen Airfield", exact: true }).click();
  await expect.element(airfield).toBeVisible();
  expect(mutations).toHaveBeenCalledTimes(3);
});

it("marks the current initiative done and reopens it from the palette", async () => {
  await using stack = new AsyncDisposableStack();
  const { mutations, router, scopes, secondGroupId } = await mountGroupsFixture(stack);
  await act(() =>
    router.navigate({
      to: "/initiatives/$groupId",
      params: { groupId: secondGroupId },
      search: { initiativeEnvironment: ENVIRONMENT_ID },
    }),
  );
  const palette = page.getByTestId("command-palette");
  const markDone = palette.getByRole("option", { name: "Mark initiative done", exact: true });
  const reopen = palette.getByRole("option", { name: "Reopen initiative", exact: true });
  await act(() => openCommandPalette());
  await palette.getByRole("combobox").fill("initiative");
  await expect.element(reopen).not.toBeInTheDocument();
  await markDone.click();
  await expect.element(page.getByRole("button", { name: "Reopen initiative" })).toBeVisible();
  expect(mutations).toHaveBeenLastCalledWith([
    { type: "group.set-status", groupId: secondGroupId, status: "done" },
  ]);

  await act(() => openCommandPalette());
  await palette.getByRole("combobox").fill("initiative");
  await expect.element(markDone).not.toBeInTheDocument();
  await reopen.click();
  await expect.element(page.getByRole("combobox", { name: "Initiative status" })).toBeVisible();
  expect(mutations).toHaveBeenLastCalledWith([
    { type: "group.set-status", groupId: secondGroupId, status: "active" },
  ]);

  stack.defer(async () => {
    scopes.push(AuthOrchestrationOperateScope);
    await executeAtomQuery(appAtomRegistry, environmentSession.sessionStateAtom(ENVIRONMENT_ID), {
      refresh: true,
    });
  });
  scopes.splice(scopes.indexOf(AuthOrchestrationOperateScope), 1);
  await act(() => appAtomRegistry.refresh(environmentSession.sessionStateAtom(ENVIRONMENT_ID)));
  await expect
    .element(page.getByRole("combobox", { name: "Initiative status" }))
    .not.toBeInTheDocument();
  await act(() => openCommandPalette());
  await palette.getByRole("combobox").fill("initiative");
  await expect
    .element(palette.getByRole("option", { name: "Initiatives", exact: true }))
    .toBeVisible();
  await expect.element(markDone).not.toBeInTheDocument();
  expect(mutations).toHaveBeenCalledTimes(2);
});

it("keeps the Project group dialog open when creation fails", async () => {
  await using stack = new AsyncDisposableStack();
  const { mutations } = await mountGroupsFixture(stack);
  async function groupBy(name: string) {
    await page.getByRole("button", { name: /^View:/ }).click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
  }
  await groupBy("Project");
  await openGroupActions("Demo");
  await page.getByRole("menuitem", { name: "New group", exact: true }).click();
  await expect.element(page.getByRole("textbox", { name: "Group name" })).toBeVisible();
  await page.getByRole("textbox", { name: "Group name" }).fill("Rejected group");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect.element(page.getByText("Could not create group")).toBeVisible();
  await expect
    .element(page.getByRole("textbox", { name: "Group name" }))
    .toHaveValue("Rejected group");
  await page.getByRole("textbox", { name: "Group name" }).fill("Project group");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect.element(page.getByText("Project group", { exact: true })).toBeVisible();
  await groupBy("Named groups");

  expect(mutations).toHaveBeenCalledTimes(1);
});

it("opens the initiative chip over the tools panel and respects the setting and grant", async () => {
  await using stack = new AsyncDisposableStack();
  const { grouped, imported, mutations, otherHeader, router, scopes, secondGroupId } =
    await mountGroupsFixture(stack, { leadInitiative: true });
  const sidebarGoal = page.getByTestId("sidebar-goal").filter({ hasText: "Finish rollout" });
  await expect.element(sidebarGoal).toBeVisible();
  await expect.element(page.getByText("Closed rollout")).not.toBeInTheDocument();
  await expect.element(page.getByText("Dropped rollout")).not.toBeInTheDocument();
  await expect.element(otherHeader.getByLabelText("Initiative active")).toBeInTheDocument();
  await act(() => {
    const { dispatch } = useToolSidebarStore.getState();
    dispatch({ type: "show", view: "thread-record" });
    dispatch({ type: "pin" });
  });
  await expect.element(page.getByRole("complementary", { name: "Side panel" })).toBeVisible();
  const chip = page.getByRole("button", { name: "Also here +1", exact: true });
  await expect.element(chip).toBeVisible();
  const header = chip.element().closest<HTMLElement>("[data-docked-tool-clearance]")!;
  const panel = page.getByRole("complementary", { name: "Side panel" }).element() as HTMLElement;
  const clearance = () =>
    Number.parseFloat(header.style.getPropertyValue("--docked-tool-clearance"));
  const collapsedClearance = clearance();
  // Keep the header width fixed so moving the panel changes its overlap.
  header.style.minWidth = `${header.getBoundingClientRect().width}px`;
  const toolbar = page.getByRole("toolbar", { name: "Side panel views" });
  await act(() => {
    flushSync(() =>
      (
        toolbar.getByRole("button", { name: "Show view names" }).element() as HTMLButtonElement
      ).click(),
    );
    const panelEdge = (panel.offsetParent?.getBoundingClientRect().left ?? 0) + panel.offsetLeft;
    expect(clearance()).toBeGreaterThan(collapsedClearance);
    expect(clearance()).toBeCloseTo(header.getBoundingClientRect().right - panelEdge);
    flushSync(() =>
      (
        toolbar.getByRole("button", { name: "Hide view names" }).element() as HTMLButtonElement
      ).click(),
    );
    expect(clearance()).toBeCloseTo(collapsedClearance);
    header.style.removeProperty("min-width");
  });
  // Streaming chat output adds subtrees constantly; the docked panel must not scan each one.
  const querySelector = vi.spyOn(Element.prototype, "querySelector");
  const matches = vi.spyOn(Element.prototype, "matches");
  using _spies = {
    [Symbol.dispose]: () => {
      querySelector.mockRestore();
      matches.mockRestore();
    },
  };
  const streamed = document.createElement("div");
  streamed.append(document.createElement("p"));
  header.closest("[data-tool-sidebar-layout]")!.append(streamed);
  // Mutation observer callbacks run in the microtask queued by the append.
  await Promise.resolve();
  streamed.remove();
  await Promise.resolve();
  const scanned = [...querySelector.mock.calls, ...matches.mock.calls].filter(([selector]) =>
    selector.includes("data-docked-tool-clearance"),
  );
  expect(scanned).toEqual([]);
  await chip.click();
  await expect
    .element(page.getByRole("menuitem", { name: "Also here" }))
    .toHaveAttribute(
      "href",
      `/initiatives/${secondGroupId}?initiativeEnvironment=${ENVIRONMENT_ID}`,
    );

  const remove = page.getByRole("menuitem", { name: "Remove from Also here" });
  await expect.element(remove).toBeVisible();
  stack.defer(async () => {
    scopes.push(AuthOrchestrationOperateScope);
    await executeAtomQuery(appAtomRegistry, environmentSession.sessionStateAtom(ENVIRONMENT_ID), {
      refresh: true,
    });
  });
  scopes.splice(scopes.indexOf(AuthOrchestrationOperateScope), 1);
  await act(() => appAtomRegistry.refresh(environmentSession.sessionStateAtom(ENVIRONMENT_ID)));
  await expect.element(remove).not.toBeInTheDocument();
  await expect.element(page.getByRole("menuitem", { name: "Also here" })).toBeVisible();

  await userEvent.keyboard("{Escape}");
  const expand = page.getByRole("button", { name: "Expand goals" });
  await expand.click();
  await expect.element(page.getByRole("button", { name: "Collapse goals" })).toBeVisible();
  await expect.element(page.getByRole("complementary", { name: "Side panel" })).toBeVisible();

  await act(() => router.navigate({ to: "/settings/labs" }));
  const toggle = page.getByRole("switch", { name: "Initiatives" });
  await expect.element(toggle).toBeChecked();
  await toggle.click();
  await expect.element(toggle).not.toBeChecked();
  await vi.waitFor(() => expect(readBrowserClientSettings()?.initiativesEnabled).toBe(false));
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: {
        environmentId: ENVIRONMENT_ID,
        threadId: grouped.id,
      },
    }),
  );
  await expect.element(chip).not.toBeInTheDocument();
  await expect.element(otherHeader.getByLabelText("Initiative active")).not.toBeInTheDocument();
  const groupChip = page.getByRole("button", { name: "Demo +1", exact: true });
  await expect.element(groupChip).toBeVisible();
  await groupChip.click();
  await expect
    .element(page.getByRole("menuitem", { name: "Also here" }))
    .not.toHaveAttribute("href");
  await expect.element(sidebarGoal).not.toBeInTheDocument();
  expect(imported).toHaveBeenCalledTimes(1);
  await expect
    .element(page.getByRole("link", { name: "Open initiative Also here" }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await act(() => openCommandPalette());
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill("initiative");
  for (const name of [
    "New initiative",
    "Initiatives",
    "Done initiatives",
    "Open initiative",
    "Mark initiative done",
    "Add goal",
  ]) {
    await expect
      .element(palette.getByRole("option", { name, exact: true }))
      .not.toBeInTheDocument();
  }
  expect(mutations).not.toHaveBeenCalled();
});

it("shows the same initiative attention and goal status in each project", async () => {
  await using stack = new AsyncDisposableStack();
  await mountGroupsFixture(stack, { spanProjects: true });
  await page.getByRole("button", { name: /^View:/ }).click();
  await page.getByRole("menuitemradio", { name: "Project", exact: true }).click();
  const initiativeRows = page.getByTestId("sidebar-thread-group").filter({ hasText: "Also here" });
  await vi.waitFor(() => expect(initiativeRows.elements()).toHaveLength(2));
  for (const row of initiativeRows.elements()) expect(row.textContent).toContain("needs you");
  const goals = page.getByTestId("sidebar-goal").filter({ hasText: "Finish rollout" });
  expect(goals.elements()).toHaveLength(2);
  for (const goal of goals.elements()) expect(goal.textContent).toContain("on you");
});

it("gives initiative and goal names room in a narrow sidebar", async () => {
  await using stack = new AsyncDisposableStack();
  await mountGroupsFixture(stack, { spanProjects: true });
  await page.getByRole("button", { name: /^View:/ }).click();
  await page.getByRole("menuitemradio", { name: "Project", exact: true }).click();
  const wrapper = document.querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')!;
  const old = wrapper.style.getPropertyValue("--sidebar-width");
  stack.defer(() => wrapper.style.setProperty("--sidebar-width", old));
  wrapper.style.setProperty("--sidebar-width", "10rem");

  const initiative = page
    .getByTestId("sidebar-thread-group")
    .filter({ hasText: "Also here" })
    .first();
  await expect.element(initiative).toBeVisible();
  await expect.element(initiative.getByText("+1", { exact: true })).not.toBeVisible();
  const goal = page.getByText("Finish rollout", { exact: true }).first();
  await expect.element(goal).toBeVisible();
  expect(getComputedStyle(goal.element()).whiteSpace).toBe("nowrap");
  expect(goal.element().getBoundingClientRect().width).toBeGreaterThan(60);
});

it("converts an initiative without goals back to a plain group", async () => {
  await using stack = new AsyncDisposableStack();
  const { mutations } = await mountGroupsFixture(stack, { emptyInitiative: true });
  const row = page.getByTestId("sidebar-thread-group").filter({ hasText: "Empty initiative" });
  const open = row.getByRole("link", { name: "Open initiative Empty initiative" });
  await expect.element(open).toBeInTheDocument();
  await openGroupActions("Empty initiative");
  await page.getByRole("menuitem", { name: "Convert to group", exact: true }).click();
  await expect.element(open).not.toBeInTheDocument();
  await expect.element(row).toBeVisible();
  expect(mutations).toHaveBeenCalledOnce();
});
