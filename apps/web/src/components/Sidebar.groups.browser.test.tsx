import { createMemoryHistory } from "@tanstack/react-router";
import { flushSync } from "react-dom";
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
    leadInitiative?: boolean;
    emptyInitiative?: boolean;
    /** Puts the grouped thread in two more initiatives. */
    moreInitiatives?: boolean;
    demoInitiative?: boolean;
    /** Starts with Also here done. */
    doneInitiative?: boolean;
    /** Shows initiatives as plain groups. */
    initiativesOff?: boolean;
  } = {},
) {
  const { leadInitiative, emptyInitiative, moreInitiatives } = options;
  const betaId = GroupId.make(randomUUID());
  const gammaId = GroupId.make(randomUUID());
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
  const loose = threadWithHistory("loose", 1);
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
        options.demoInitiative
          ? { ...group(id, "Demo"), kind: "initiative", status: "active" }
          : group(id, "Demo"),
        {
          ...group(secondGroupId, "Also here"),
          kind: "initiative",
          status: options.doneInitiative ? "done" : "active",
          statusChangedAt: now,
          leadThread: leadInitiative ? scopeThreadRef(ENVIRONMENT_ID, grouped.id) : null,
        },
        ...(moreInitiatives
          ? [
              { ...group(betaId, "Beta"), kind: "initiative" as const, status: "active" as const },
              {
                ...group(gammaId, "Gamma"),
                kind: "initiative" as const,
                status: "active" as const,
                order: 2,
              },
            ]
          : []),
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
        ...(moreInitiatives
          ? [membership(betaId, grouped, 0), membership(gammaId, grouped, 0)]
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
    ...(options.initiativesOff ? { initiativesEnabled: false } : {}),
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
    localStorage.removeItem("weave:sidebar:initiative-filter");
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
  } = await mountGroupsFixture(stack, { initiativesOff: true });
  const row = (thread: typeof grouped) =>
    document.querySelector<HTMLElement>(`li[data-thread-item="${CSS.escape(keyOf(thread))}"]`);
  const header = page
    .getByTestId("sidebar-thread-group")
    .filter({ hasText: "Demo" })
    .getByRole("button", { name: /^Demo(?! group actions)/ });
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

it("hides the open thread in a closed group and marks the group's header instead", async () => {
  await using stack = new AsyncDisposableStack();
  const { grouped, loose, keyOf, otherHeader, router } = await mountGroupsFixture(stack, {
    initiativesOff: true,
  });
  const rows = () =>
    document.querySelectorAll(`li[data-thread-item="${CSS.escape(keyOf(grouped))}"]`);
  const header = page
    .getByTestId("sidebar-thread-group")
    .filter({ hasText: "Demo" })
    .getByRole("button", { name: /^Demo(?! group actions)/ });
  await expect.element(header).toBeVisible();
  await expect.element(otherHeader).toBeVisible();
  await vi.waitFor(() => expect(rows()).toHaveLength(2));
  await expect.element(header).not.toHaveAttribute("aria-current");
  // The shift guard ignores presses on rows that moved in the last 500ms, as these did on load.
  using _clock = vi.spyOn(performance, "now").mockReturnValue(1e12);

  await header.click();
  await expect.element(header).toHaveAttribute("aria-expanded", "false");
  await expect.element(header).toHaveAttribute("aria-current", "true");
  await expect.element(header).toHaveAccessibleName(/holds the open thread/);
  // The copy in Also here stays; Demo's copy goes with the rest of the group.
  expect(rows()).toHaveLength(1);
  await expect.element(otherHeader).not.toHaveAttribute("aria-current");

  _clock.mockReturnValue(2e12);
  await otherHeader.click();
  await expect.element(otherHeader).toHaveAttribute("aria-current", "true");
  expect(rows()).toHaveLength(0);
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${grouped.id}`);

  // Next or previous thread steps out of the closed groups from where the open thread sits.
  const looseRow = document.querySelector(`li[data-thread-item="${CSS.escape(keyOf(loose))}"]`)!;
  const looseFirst =
    looseRow.compareDocumentPosition(header.element()) & Node.DOCUMENT_POSITION_FOLLOWING;
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Control";
  await userEvent.keyboard(`{${mod}>}{${looseFirst ? "ArrowUp" : "ArrowDown"}}{/${mod}}`);
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${loose.id}`),
  );
  await expect.element(header).not.toHaveAttribute("aria-current");
  await expect.element(otherHeader).not.toHaveAttribute("aria-current");
  await act(() => router.history.back());
  await expect.element(header).toHaveAttribute("aria-current", "true");
  await expect.element(header).toHaveAttribute("aria-expanded", "false");

  _clock.mockReturnValue(3e12);
  await header.click();
  await expect.element(header).toHaveAttribute("aria-expanded", "true");
  await expect.element(header).not.toHaveAttribute("aria-current");
  await vi.waitFor(() => expect(rows()).toHaveLength(1));

  _clock.mockReturnValue(4e12);
  await header.click();
  await expect.element(header).toHaveAttribute("aria-current", "true");
  await userEvent.keyboard(`{${mod}>}{Shift>}s{/Shift}{/${mod}}`);
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${loose.id}`),
  );
});

async function createAirfieldInitiative() {
  await act(() => openCommandPalette());
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill("New initiative");
  await palette.getByRole("option", { name: "New initiative", exact: true }).click();
  await page.getByRole("textbox", { name: "Initiative name" }).fill("Airfield");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "Initiative name" }))
    .not.toBeInTheDocument();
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

it("opens an initiative from the palette", async () => {
  await using stack = new AsyncDisposableStack();
  const { router } = await mountGroupsFixture(stack);
  const threadPath = router.state.location.pathname;
  await createAirfieldInitiative();
  await act(() => openCommandPalette());
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill("Initiatives");
  await palette.getByRole("option", { name: "Initiatives", exact: true }).click();
  await palette.getByRole("option", { name: "Airfield", exact: true }).click();
  const tool = page.getByRole("region", { name: "Initiative", exact: true });
  await expect
    .element(tool.getByRole("combobox", { name: "Choose initiative" }))
    .toHaveTextContent("Airfield");
  expect(router.state.location.pathname).toBe(threadPath);
});

async function findVisiblePaletteOption(name: string) {
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill(name);
  const firstResult = palette.getByRole("option").first();
  await expect.element(firstResult).toHaveAccessibleName(name);
  const option = palette.getByRole("option", { name, exact: true });
  await expect.element(option).toBeInViewport();
  return option;
}

it("reopens a done initiative from the palette and shows it on its threads again", async () => {
  await using stack = new AsyncDisposableStack();
  const { mutations } = await mountGroupsFixture(stack, { doneInitiative: true });
  const chip = page.getByRole("button", { name: "Show only initiative Also here" });
  await expect.element(page.getByRole("button", { name: /^Thread loose/ })).toBeVisible();
  await expect.element(chip).not.toBeInTheDocument();
  await act(() => openCommandPalette());
  const doneInitiatives = await findVisiblePaletteOption("Done initiatives");
  await doneInitiatives.click();
  const reopen = page
    .getByTestId("command-palette")
    .getByRole("option", { name: "Reopen Also here", exact: true });
  await expect.element(reopen).toBeInViewport();
  await reopen.click();
  await expect.element(chip).toBeVisible();
  expect(mutations).toHaveBeenCalledTimes(1);
});

it("marks the current initiative done and reopens it from the palette", async () => {
  await using stack = new AsyncDisposableStack();
  const { grouped, mutations, router, scopes, secondGroupId } = await mountGroupsFixture(stack);
  // An old initiative page link opens the initiative beside the thread it names.
  await act(() =>
    router.navigate({
      to: "/initiatives/$groupId",
      params: { groupId: secondGroupId },
      search: {
        initiativeEnvironment: ENVIRONMENT_ID,
        returnEnvironment: ENVIRONMENT_ID,
        returnThread: grouped.id,
      },
    }),
  );
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${grouped.id}`),
  );
  const palette = page.getByTestId("command-palette");
  await act(() => openCommandPalette());
  const markDone = await findVisiblePaletteOption("Mark initiative done");
  await expect
    .element(palette.getByRole("option", { name: "Reopen initiative", exact: true }))
    .not.toBeInTheDocument();
  await markDone.click();
  await expect.element(page.getByRole("button", { name: "Reopen initiative" })).toBeVisible();
  expect(mutations).toHaveBeenLastCalledWith([
    { type: "group.set-status", groupId: secondGroupId, status: "done" },
  ]);

  await act(() => openCommandPalette());
  const reopen = await findVisiblePaletteOption("Reopen initiative");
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

it("shows one initiative row per membership with a keyboard-accessible remove action", async () => {
  await using stack = new AsyncDisposableStack();
  await mountGroupsFixture(stack, { moreInitiatives: true, demoInitiative: true });
  const chip = page.getByRole("button", { name: "Demo +3", exact: true });
  await chip.click();
  const menu = page.getByRole("menu");
  await expect.element(menu.getByText("Initiatives", { exact: true })).toBeVisible();
  await expect.element(menu.getByRole("group")).toHaveAccessibleName("Initiatives");
  expect(menu.getByRole("group").element().children).toHaveLength(5);
  // Keys reach the menu only once its opening moves focus off the chip.
  await expect.element(menu).toHaveFocus();

  await userEvent.keyboard("{Home}");
  await expect.element(menu.getByRole("menuitem", { name: "Demo", exact: true })).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  await expect
    .element(menu.getByRole("menuitem", { name: "Also here", exact: true }))
    .toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(menu.getByRole("menuitem", { name: "Remove from Also here" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("button", { name: "Demo +2", exact: true })).toBeVisible();
});

it("opens the initiative chip over the tools panel and respects the setting and grant", async () => {
  await using stack = new AsyncDisposableStack();
  const { grouped, imported, mutations, otherHeader, router, scopes } = await mountGroupsFixture(
    stack,
    { leadInitiative: true },
  );
  const rowChip = page.getByRole("button", { name: "Show only initiative Also here" });
  await expect.element(rowChip).toBeVisible();
  await expect.element(otherHeader).not.toBeInTheDocument();
  await act(() => {
    const { dispatch } = useToolSidebarStore.getState();
    dispatch({ type: "show", view: "checklist" });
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
  const threadPath = router.state.location.pathname;
  await page.getByRole("menuitem", { name: "Also here" }).click();
  const initiative = page.getByRole("region", { name: "Initiative", exact: true });
  await expect
    .element(initiative.getByRole("heading", { name: "Also here", exact: true }))
    .toBeVisible();
  expect(initiative.getByRole("link", { name: "Open as page" }).query()).toBeNull();
  expect(router.state.location.pathname).toBe(threadPath);
  await chip.click();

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
  const goals = page.getByRole("button", { name: "Goals", exact: true });
  await goals.click();
  await expect.element(goals).toHaveAttribute("aria-expanded", "true");
  await expect
    .element(page.getByRole("region", { name: "Initiative goals" }).getByText("1 open goal"))
    .toBeVisible();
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
  await expect.element(rowChip).not.toBeInTheDocument();
  await expect.element(otherHeader).toBeVisible();
  const groupChip = page.getByRole("button", { name: "Demo +1", exact: true });
  await expect.element(groupChip).toBeVisible();
  await groupChip.click();
  await expect
    .element(page.getByRole("menuitem", { name: "Also here" }))
    .not.toHaveAttribute("href");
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

it("draws a thread in three initiatives once, with chips that filter the list", async () => {
  await using stack = new AsyncDisposableStack();
  const {
    grouped,
    loose: otherThread,
    keyOf,
    router,
  } = await mountGroupsFixture(stack, {
    moreInitiatives: true,
    emptyInitiative: true,
  });
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: otherThread.id },
    }),
  );
  const alsoHere = page.getByRole("button", { name: "Show only initiative Also here" });
  const beta = page.getByRole("button", { name: "Show only initiative Beta" });
  await expect.element(alsoHere).toBeVisible();
  await expect.element(beta).toBeVisible();
  const row = page.elementLocator(
    document.querySelector(`li[data-thread-item="${CSS.escape(keyOf(grouped))}"]`)!,
  );
  await expect.element(row.getByText("+1", { exact: true })).toBeVisible();
  const more = row.getByRole("button", { name: "1 more initiative" });
  const threadPath = router.state.location.pathname;
  await act(() => (beta.element() as HTMLElement).focus());
  await userEvent.keyboard("{Tab}");
  await expect.element(more).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  const overflow = page.getByRole("dialog", { name: "Hidden initiatives" });
  await expect.element(overflow.getByText("Gamma", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: /^Thread loose/ })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(overflow).not.toBeInTheDocument();
  await expect.element(more).toHaveFocus();
  // The row shift guard can swallow a pointer press immediately after mounting.
  await act(() => (more.element() as HTMLElement).click());
  const hiddenName = overflow.getByText("Gamma", { exact: true });
  await expect.element(hiddenName).toBeVisible();
  await hiddenName.click();
  const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
  await act(() => {
    hiddenName.element().dispatchEvent(menu);
  });
  expect(menu.defaultPrevented).toBe(false);
  await userEvent.keyboard("{Escape}");
  expect(router.state.location.pathname).toBe(threadPath);
  await expect
    .element(page.getByRole("button", { name: "Show only initiative Gamma" }))
    .not.toBeInTheDocument();
  expect(
    document.querySelectorAll(`li[data-thread-item="${CSS.escape(keyOf(grouped))}"]`),
  ).toHaveLength(1);
  expect(page.getByTestId("sidebar-thread-group").filter({ hasText: "Also here" }).query()).toBe(
    null,
  );
  expect(page.getByText("Empty initiative").query()).toBeNull();

  const loose = page.getByRole("button", { name: /^Thread loose/ });
  await expect.element(loose).toBeVisible();
  // A pointer press would meet the shift guard while rows settle; the click alone is the chip's.
  await act(() => (beta.element() as HTMLElement).click());
  const filter = page.getByLabelText(/; initiative: Beta$/);
  await expect.element(filter).toBeInTheDocument();
  await expect.element(loose).not.toBeInTheDocument();
  await expect.element(beta).toHaveAttribute("aria-pressed", "true");
  await expect.element(alsoHere).toHaveAttribute("aria-pressed", "false");
  await filter.click();
  const initiatives = page.getByRole("group", { name: "Initiatives" });
  await expect
    .element(initiatives.getByRole("button", { name: "Beta", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await initiatives.getByRole("button", { name: "Clear initiative filter" }).click();
  await expect.element(loose).toBeVisible();
  await expect.element(filter).not.toBeInTheDocument();
  await expect.element(beta).toHaveAttribute("aria-pressed", "false");

  await act(() => (beta.element() as HTMLElement).click());
  const pill = page.getByRole("button", { name: "Clear initiative filter Beta" });
  await expect.element(pill).toHaveTextContent("Initiative: Beta");
  await pill.click();
  await expect.element(pill).not.toBeInTheDocument();
  await expect.element(loose).toBeVisible();
});
