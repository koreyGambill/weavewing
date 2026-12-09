import { createMemoryHistory } from "@tanstack/react-router";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthStandardClientScopes,
  GroupId,
  GroupMembershipId,
  WS_METHODS,
  type AuthEnvironmentScope,
  type Group,
  type GroupCommand,
  type GroupDispatchInput,
  type GroupProjection,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "../../AppRoot";
import "../ChatView";
import "../../index.css";
import {
  __setClientSettingsForTests,
  getClientSettings,
  updateClientSettings,
} from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentSession } from "../../state/session";
import { getRouter } from "../../router";
import { randomUUID } from "../../lib/utils";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { useSideToolPreferences } from "../SideToolFrame";

vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("../../rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const timestamp = "2020-01-01T00:00:00.000Z";

const setup = Effect.fnUntraced(function* (
  options: {
    scopes?: readonly AuthEnvironmentScope[];
    enabled?: boolean;
    defer?: boolean;
  } = {},
) {
  const previous = getClientSettings();
  const settingsKey = "weave:client-settings:v1";
  const savedSettings = localStorage.getItem(settingsKey);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    initiativesEnabled: options.enabled ?? true,
    onboardingCompletedAt: timestamp,
  });
  const lead = { ...threadWithHistory("lead", 1), title: "Lead thread" };
  const helper = { ...threadWithHistory("helper", 1), title: "Helper thread" };
  const initiativeId = GroupId.make(randomUUID());
  const firstId = GroupId.make(randomUUID());
  const otherId = GroupId.make(randomUUID());
  const group = (id: GroupId, name: string): Group => ({
    id,
    name,
    parentId: initiativeId,
    kind: "goal",
    order: 0,
    homeProject: { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
    notes: "",
    notesEditedAt: null,
    status: null,
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const initial: GroupProjection = {
    sequence: 1,
    groups: [
      {
        ...group(initiativeId, "Improve navigation"),
        kind: "initiative",
        parentId: null,
        status: "active",
        leadThread: { environmentId: ENVIRONMENT_ID, threadId: lead.id },
      },
      {
        ...group(firstId, "First goal"),
        notes: "The first draft is ready.",
        notesEditedAt: timestamp,
      },
      { ...group(otherId, "Other goal"), order: 1 },
    ],
    memberships: [lead, helper].map((thread, order) => ({
      id: GroupMembershipId.make(randomUUID()),
      groupId: initiativeId,
      order,
      thread: { environmentId: ENVIRONMENT_ID, threadId: thread.id },
      relation: "member",
      addedBy: { kind: "user" },
      createdAt: timestamp,
      updatedAt: timestamp,
    })),
  };
  const live = yield* SubscriptionRef.make<GroupProjection | null>(options.defer ? null : initial);
  const subscribe = vi.fn(() =>
    Stream.filter(SubscriptionRef.changes(live), (value) => value !== null),
  );
  const commands: GroupCommand[] = [];
  const environment = installFakeEnvironment(
    [lead, helper],
    options.scopes ? { scopes: options.scopes } : {},
  );
  const subscription = answerRpc(WS_METHODS.groupsSubscribe, subscribe);
  const dispatch = answerRpc(WS_METHODS.groupsDispatch, ({ commands: batch }: GroupDispatchInput) =>
    Effect.gen(function* () {
      const previous = (yield* SubscriptionRef.get(live)) ?? initial;
      let groups = [...previous.groups];
      let memberships = [...previous.memberships];
      commands.push(...batch);
      for (const command of batch) {
        if (command.type === "group.create") groups.push(group(command.groupId, command.name));
        if (command.type === "membership.add")
          memberships.push({
            ...initial.memberships[0]!,
            id: GroupMembershipId.make(randomUUID()),
            groupId: command.groupId,
            thread: { environmentId: ENVIRONMENT_ID, threadId: command.threadId },
            relation: command.relation ?? "member",
          });
        if (command.type === "membership.remove")
          memberships = memberships.filter(
            (link) => link.groupId !== command.groupId || link.thread.threadId !== command.threadId,
          );
        groups = groups.map((record) => {
          if (record.id !== command.groupId) return record;
          switch (command.type) {
            case "group.rename":
              return { ...record, name: command.name };
            case "group.set-notes":
              return { ...record, notes: command.notes, notesEditedAt: timestamp };
            case "group.set-status":
              return { ...record, status: command.status };
            case "group.add-tracker-link":
              return {
                ...record,
                trackerLinks: [
                  ...record.trackerLinks,
                  { ...command.link, createdAt: timestamp, updatedAt: timestamp },
                ],
              };
            case "group.remove-tracker-link":
              return {
                ...record,
                trackerLinks: record.trackerLinks.filter((link) => link.id !== command.linkId),
              };

            case "group.set-lead":
              return {
                ...record,
                leadThread: command.threadId
                  ? { environmentId: ENVIRONMENT_ID, threadId: command.threadId }
                  : null,
              };
            default:
              return record;
          }
        });
      }
      const sequence = previous.sequence + 1;
      yield* SubscriptionRef.set(live, { sequence, groups, memberships });
      return { sequence };
    }),
  );
  const history = answerRpc(
    WS_METHODS.groupsHistory,
    ({ beforeSequence }: { beforeSequence?: number }) =>
      Effect.succeed({
        entries: [
          {
            sequence: beforeSequence ? 1 : 2,
            occurredAt: timestamp,
            actor: beforeSequence
              ? { kind: "system" }
              : { kind: "thread", environmentId: ENVIRONMENT_ID, threadId: helper.id },
            changes: [{ entity: "group", before: null, after: initial.groups[1] }],
          },
        ],
        nextBeforeSequence: beforeSequence ? null : 2,
      }),
  );
  return {
    initiativeId,
    firstId,
    lead,
    helper,
    commands,
    subscribe,
    pageUrl: `/initiatives/${initiativeId}?initiativeEnvironment=${ENVIRONMENT_ID}`,
    publish: SubscriptionRef.set(live, initial),
    [Symbol.dispose]() {
      history[Symbol.dispose]();
      dispatch[Symbol.dispose]();
      subscription[Symbol.dispose]();
      environment[Symbol.dispose]();
      if (savedSettings === null) localStorage.removeItem(settingsKey);
      else localStorage.setItem(settingsKey, savedSettings);
      __setClientSettingsForTests(previous);
    },
  };
});

async function openApp(url: string) {
  await page.viewport(1400, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: [url] }));
  await router.load();
  const screen = await render(<AppRoot router={router} />, { router: false });
  await act(() => appAtomRegistry.refresh(environmentSession.sessionStateAtom(ENVIRONMENT_ID)));
  return Object.assign(screen, { appRouter: router });
}

async function goalAction(name: string, action: string) {
  await page.getByRole("button", { name: `Actions for ${name}` }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

it.effect("explains missing read access without opening the projection stream", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({
      scopes: AuthStandardClientScopes.filter((scope) => scope !== AuthOrchestrationReadScope),
    });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.pageUrl);
      await expect
        .element(page.getByText("You need read access to view this initiative."))
        .toBeVisible();
      expect(fixture.subscribe).not.toHaveBeenCalled();
    });
  }),
);

it.effect(
  "shares one stream and sends goal edits, closure, link and unlink through the client",
  () =>
    Effect.gen(function* () {
      using fixture = yield* setup();
      yield* Effect.promise(async () => {
        await using app = await openApp(
          `/${ENVIRONMENT_ID}/${fixture.lead.id}?focusGoal=${fixture.firstId}`,
        );
        const strip = page.getByRole("region", { name: "Initiative goals" });
        await expect.element(strip.getByRole("heading", { name: "First goal" })).toBeVisible();
        expect(fixture.subscribe).toHaveBeenCalledTimes(1);
        await expect.element(strip.getByText("not started", { exact: true })).toBeVisible();
        await goalAction("First goal", "Mark done");
        await expect.element(strip.getByRole("heading", { name: "Other goal" })).toBeVisible();
        await strip.getByRole("button", { name: "Done", exact: true }).click();
        await goalAction("First goal", "Reopen");
        await expect
          .element(strip.getByRole("heading", { name: "First goal" }))
          .not.toBeInTheDocument();
        await strip.getByRole("button", { name: "Done", exact: true }).click();
        await strip.getByRole("button", { name: "Add goal" }).click();
        let dialog = page.getByRole("dialog", { name: "Add goal" });
        await dialog.getByLabelText("Name").fill("New goal");
        await dialog.getByLabelText("Summary").fill("New summary");
        await dialog.getByRole("button", { name: "Add goal" }).click();
        await goalAction("New goal", "Edit");
        dialog = page.getByRole("dialog", { name: "Edit goal" });
        await expect.element(dialog.getByLabelText("Name")).toHaveAttribute("maxlength", "512");
        await dialog.getByLabelText("Name").fill("Renamed goal");
        await dialog.getByRole("button", { name: "Save" }).click();
        await goalAction("Renamed goal", "Link thread");
        dialog = page.getByRole("dialog", { name: "Link a thread" });
        await dialog.getByRole("combobox", { name: "Thread", exact: true }).click();
        await page.getByRole("option", { name: "Helper thread", exact: true }).click();
        await dialog.getByRole("button", { name: "Link thread" }).click();
        await expect
          .element(strip.getByRole("link", { name: "Helper thread", exact: true }))
          .toBeVisible();
        await goalAction("Renamed goal", "Link thread");
        await expect.element(dialog.getByRole("button", { name: "Link thread" })).toBeDisabled();
        await expect
          .element(dialog.getByRole("combobox", { name: "Relationship" }))
          .toHaveTextContent("Helping");
        await userEvent.keyboard("{Escape}");
        await strip.getByRole("button", { name: "Unlink Helper thread" }).click();
        await expect
          .element(strip.getByRole("link", { name: "Helper thread", exact: true }))
          .not.toBeInTheDocument();
        expect(fixture.commands.map(({ type }) => type)).toEqual([
          "group.set-status",
          "group.set-status",
          "group.create",
          "group.set-notes",
          "group.rename",
          "membership.add",
          "membership.remove",
        ]);
        expect(app.appRouter.state.location.search).toMatchObject({ focusGoal: fixture.firstId });
      });
    }),
);

it.effect(
  "shows page loading and missing states and edits initiative status and metadata in the app shell",
  () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireDisposable(setup({ defer: true }));
      const app = yield* Effect.acquireDisposable(Effect.promise(() => openApp(fixture.pageUrl)));
      yield* Effect.promise(async () => {
        await expect
          .element(page.getByText("Loading initiative…", { exact: true }), { timeout: 5000 })
          .toBeVisible();
      });
      yield* fixture.publish;
      yield* Effect.promise(async () => {
        const heading = page.getByRole("heading", { name: "Improve navigation", level: 1 });
        await expect.element(heading, { timeout: 3500 }).toBeVisible();
        expect(heading.element().closest("[data-sidebar-resize-width]")).not.toBeNull();
        const addGoal = page.getByRole("button", { name: "Add goal" });
        await expect.element(addGoal).toBeVisible();
        expect(getComputedStyle(addGoal.element()).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");

        const status = page.getByRole("combobox", { name: "Initiative status" });
        await expect.element(status, { timeout: 3500 }).toHaveTextContent("Active");
        expect(status.element().getBoundingClientRect().width).toBeLessThan(
          status.element().closest("header")!.getBoundingClientRect().width / 2,
        );
        await status.click();
        const done = page.getByRole("option", { name: "Done", exact: true });
        await expect.element(done, { timeout: 3500 }).toBeVisible();
        await done.click();
        const reopen = page.getByRole("button", { name: "Reopen initiative" });
        await expect.element(reopen, { timeout: 3500 }).toBeVisible();
        await reopen.click();
        await expect.element(status, { timeout: 3500 }).toHaveTextContent("Active");
        await page.getByRole("button", { name: "Edit initiative" }).click();
        const dialog = page.getByRole("dialog", { name: "Edit initiative" });
        const name = dialog.getByLabelText("Name");
        await expect.element(name).toBeVisible();
        expect(
          name.element().getBoundingClientRect().left -
            dialog.element().getBoundingClientRect().left,
        ).toBeGreaterThanOrEqual(16);
        await name.fill("Navigation follow-up");
        await dialog.getByLabelText("Objective").fill("Verify the full route.");
        const lead = dialog.getByRole("combobox", { name: "Lead thread" });
        await expect.element(lead, { timeout: 3500 }).toBeVisible();
        await lead.click();
        await page.getByRole("option", { name: "Helper thread", exact: true }).click();
        await dialog.getByRole("button", { name: "Save initiative" }).click();
        await expect
          .element(page.getByRole("heading", { name: "Navigation follow-up" }))
          .toBeVisible();
        expect(fixture.commands).toContainEqual({
          type: "group.set-lead",
          groupId: fixture.initiativeId,
          threadId: fixture.helper.id,
        });
        await act(() =>
          app.appRouter.navigate({ to: "/initiatives/$groupId", params: { groupId: "invalid" } }),
        );
        await expect
          .element(page.getByText("Initiative not found.", { exact: true }))
          .toBeVisible();
        await act(() => updateClientSettings({ initiativesEnabled: false }));
        await expect
          .element(page.getByText("Initiatives are turned off.", { exact: true }))
          .toBeVisible();
      });
    }),
);

it.effect("renders read-only initiative history with the shared UTC preference and actor", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({
      scopes: AuthStandardClientScopes.filter((scope) => scope !== AuthOrchestrationOperateScope),
    });
    yield* Effect.promise(async () => {
      const previousUtc = useSideToolPreferences.getState().utc;
      using _utc = {
        [Symbol.dispose]: () => useSideToolPreferences.getState().setUtc(previousUtc),
      };
      useSideToolPreferences.getState().setUtc(false);
      await using _app = await openApp(fixture.pageUrl);
      await expect
        .element(page.getByRole("heading", { name: "Improve navigation" }), { timeout: 5000 })
        .toBeVisible();
      await expect.element(page.getByRole("button", { name: "Add goal" })).not.toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: "Edit initiative" }))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole("combobox", { name: "Initiative status" }))
        .not.toBeInTheDocument();
      const history = page.getByRole("region", { name: "Initiative history" });
      await history.getByRole("button", { name: "History", exact: true }).click();
      await expect.element(history.getByText("Helper thread", { exact: true })).toBeVisible();
      await history.getByRole("button", { name: "UTC" }).click();
      expect(useSideToolPreferences.getState().utc).toBe(true);
      await history.getByRole("button", { name: "Older" }).click();
      await expect.element(history.getByText("System", { exact: true })).toBeVisible();
    });
  }),
);

it.effect("gives the collapsed summary room for two lines at 300 and 560 pixels", () =>
  Effect.gen(function* () {
    using fixture = yield* setup();
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      const strip = page.getByRole("region", { name: "Initiative goals" });
      const summary = strip.getByText("The first draft is ready.", { exact: false });
      await expect.element(summary).toBeVisible();
      const column = strip.element().closest<HTMLElement>("[data-chat-column]")!;
      for (const width of [300, 560]) {
        column.style.flex = `0 0 ${width}px`;
        column.style.width = `${width}px`;
        const box = summary.element().getBoundingClientRect();
        const lineHeight = Number.parseFloat(getComputedStyle(summary.element()).lineHeight);
        expect(column.getBoundingClientRect().width).toBeCloseTo(width);
        expect(box.width).toBeGreaterThan(width - 70);
        expect(box.height).toBeLessThanOrEqual(2 * lineHeight + 1);
        const expand = strip.getByRole("button", { name: "Expand goals" }).element();
        expect(expand.getBoundingClientRect().right).toBeLessThanOrEqual(
          strip.element().getBoundingClientRect().right,
        );
      }
    });
  }),
);

it.effect(
  "adds and removes initiative tracker links through dispatch and rejects other protocols",
  () =>
    Effect.gen(function* () {
      using fixture = yield* setup();
      yield* Effect.promise(async () => {
        await using _app = await openApp(fixture.pageUrl);
        await page.getByRole("button", { name: "Add tracker link" }).click();
        const dialog = page.getByRole("dialog", { name: "Add tracker link" });
        const tracker = dialog.getByLabelText("Tracker", { exact: true });
        await expect.element(tracker).toBeVisible();
        expect(
          tracker.element().getBoundingClientRect().left -
            dialog.element().getBoundingClientRect().left,
        ).toBeGreaterThanOrEqual(16);
        await expect.element(dialog.getByRole("combobox", { name: "Link type" })).toBeVisible();
        await tracker.fill("Example Tracker");
        await dialog.getByLabelText("Key", { exact: true }).fill("TASK-7");
        await dialog.getByLabelText("URL", { exact: true }).fill("ftp://tracker.example/task-7");
        await dialog.getByRole("button", { name: "Add link" }).click();
        await expect
          .element(dialog.getByRole("alert"))
          .toHaveTextContent("Enter a tracker, a key, and an HTTP or HTTPS URL.");
        expect(fixture.commands).toEqual([]);
        const url = "https://tracker.example/task-7";
        await dialog.getByLabelText("URL", { exact: true }).fill(url);
        await dialog.getByRole("button", { name: "Add link" }).click();
        const link = page.getByRole("link", { name: "TASK-7" });
        await expect.element(link).toHaveAttribute("href", url);
        await page.getByRole("button", { name: "Remove tracker link TASK-7" }).click();
        await expect.element(link).not.toBeInTheDocument();
        expect(fixture.commands.map(({ type }) => type)).toEqual([
          "group.add-tracker-link",
          "group.remove-tracker-link",
        ]);
      });
    }),
);
