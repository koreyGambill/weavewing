import { createMemoryHistory } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { Persistence } from "@weave/client-runtime/platform";
import { EnvironmentQueryStore } from "@weave/client-runtime/state/query-persistence";
import {
  GroupId,
  GroupMembershipId,
  type Group,
  type GroupProjection,
  ProfileId,
  type ProfileList,
  type ThreadId,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { DEFAULT_SIDEBAR_LIST } from "~/components/sidebar/sidebarFields";
import * as ConnectionStorage from "~/connection/storage";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { rememberProfiles } from "~/profiles/profiles";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { sidebarGroupProjectionsAtom } from "~/state/groups";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  publishGroups,
  shellSnapshot,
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

const at = "2026-01-01T00:00:00.000Z";
const PROFILES: ProfileList = [
  { id: ProfileId.make("work"), name: "Work", symbol: "briefcase", color: "indigo", first: true },
  { id: ProfileId.make("home"), name: "Home", symbol: "home", color: "emerald", first: false },
];
const groupId = (n: number) => GroupId.make(`00000000-0000-4000-8000-00000000000${n}`);
const group = (n: number, name: string, change: Partial<Group>): Group => ({
  id: groupId(n),
  name,
  parentId: null,
  homeProject: { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
  kind: "group",
  order: n,
  notes: "",
  notesEditedAt: null,
  status: null,
  statusChangedAt: null,
  leadThread: null,
  briefRef: null,
  trackerLinks: [],
  createdAt: at,
  updatedAt: at,
  ...change,
});
const member = (n: number, threadId: ThreadId): GroupProjection["memberships"][number] => ({
  id: GroupMembershipId.make(`00000000-0000-4000-9000-00000000000${n}`),
  groupId: groupId(n),
  thread: scopeThreadRef(ENVIRONMENT_ID, threadId),
  relation: "member",
  order: 0,
  addedBy: { kind: "user" },
  createdAt: at,
  updatedAt: at,
});

const threads = ["one", "two", "three"].map((name) => threadWithHistory(name, 1));
const [one, two, three] = threads.map(({ id }) => id) as [ThreadId, ThreadId, ThreadId];
const answer: GroupProjection = {
  sequence: 3,
  groups: [
    group(1, "Planning", {}),
    group(2, "Launch", { kind: "initiative", status: "active", notes: "Words" }),
    group(3, "Ship it", { kind: "goal", parentId: groupId(2) }),
    group(5, "Plan it", { kind: "goal", parentId: groupId(2), status: "done" }),
    group(4, "Private", { homeProfileId: PROFILES[1]!.id }),
  ],
  memberships: [member(1, three), member(2, two), member(4, one)],
};

/** Leaves on the device what an earlier run of the app saved. */
const saveList = Effect.gen(function* () {
  const cache = yield* Persistence.EnvironmentCacheStore;
  yield* Effect.addFinalizer(() => Effect.ignore(cache.clear(ENVIRONMENT_ID)));
  yield* cache.saveShell(ENVIRONMENT_ID, shellSnapshot().snapshot);
  const origin = { serverVersion: "0.0.0", databaseMigration: null, snapshotAt: 0 };
  const payload = JSON.stringify({ origin, projection: answer });
  yield* (yield* EnvironmentQueryStore)!.save(ENVIRONMENT_ID, "groups", payload);
});

async function opensBeforeTheAnswer() {
  await using stack = new AsyncDisposableStack();
  const settings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(settings));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: at,
    sidebarList: { ...DEFAULT_SIDEBAR_LIST, group: "arcs" },
  });
  rememberProfiles(PROFILES);
  stack.defer(() => rememberProfiles([]));

  await page.viewport(1440, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${one}`] }));
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  const list = page.getByRole("navigation", { name: "Threads" });
  const row = (id: ThreadId) =>
    document.querySelector<HTMLElement>(
      `li[data-thread-item="${CSS.escape(scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, id)))}"]`,
    );
  const button = list.getByRole("button", { name: /^Thread two/ }).first();
  await expect.element(button).toBeVisible();
  await expect.element(list.getByText("Planning")).toBeVisible();
  await expect.element(list.getByText("Launch")).toBeVisible();
  // It belongs to the profile that is not open.
  await expect.element(list.getByText("Private")).not.toBeInTheDocument();

  await userEvent.click(button);
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${two}`));

  const tops = () => [one, two, three].map((id) => row(id)?.offsetTop);
  const arc = list.getByTestId("sidebar-arc-heading");
  const look = () => arc.element().innerHTML;
  await expect.element(arc).toHaveTextContent("Launch");
  const [before, drawn] = [tops(), look()];
  await act(() => void publishGroups(answer));
  await vi.waitFor(() =>
    expect(appAtomRegistry.get(sidebarGroupProjectionsAtom).get(ENVIRONMENT_ID)).toBe(answer),
  );
  expect(tops()).toEqual(before);
  // Its name has its color, and its ring how far it is, from the start.
  expect(look()).toBe(drawn);
  await expect.element(list.getByText("Private")).not.toBeInTheDocument();
}

// Live, as saved answers carry the time and the app drops old ones.
it.live("opens a thread before the folders are confirmed, and moves no row when they are", () =>
  Effect.gen(function* () {
    yield* Effect.acquireDisposable(
      Effect.sync(() =>
        installFakeEnvironment(threads, {
          profiles: PROFILES,
          groups: {
            held: true,
            snapshot: answer,
            importGroups: () => answer,
            dispatch: () => answer,
          },
        }),
      ),
    );
    yield* saveList;
    yield* Effect.promise(opensBeforeTheAnswer);
  }).pipe(Effect.provide(ConnectionStorage.layer)),
);
