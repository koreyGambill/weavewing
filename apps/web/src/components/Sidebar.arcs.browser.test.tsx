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
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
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

async function mountArcs(stack: AsyncDisposableStack) {
  await page.viewport(1440, 900);
  const lead: FakeThread = {
    ...threadWithHistory("lead", 1),
    shell: {
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("lead-request"),
        kind: "user_input",
        createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
      },
    },
  };
  const loose = threadWithHistory("loose", 1);
  const now = IsoDateTime.make("2026-01-01T00:00:00.000Z");
  const arc = (name: string, order: number, led: boolean) => ({
    id: GroupId.make(randomUUID()),
    name,
    homeProject: { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
    parentId: null,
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
  const arcs = [arc("Led arc", 0, true), arc("Second led arc", 1, true)];
  const snapshot: GroupProjection = {
    sequence: 1,
    groups: arcs,
    memberships: arcs.map((group) => ({
      id: GroupMembershipId.make(randomUUID()),
      groupId: group.id,
      thread: scopeThreadRef(ENVIRONMENT_ID, lead.id),
      relation: "member" as const,
      order: 0,
      addedBy: { kind: "user" as const },
      createdAt: now,
      updatedAt: now,
    })),
  };
  stack.use(
    installFakeEnvironment([lead, loose], {
      acceptCommands: true,
      scopes: [...AuthStandardClientScopes],
      groups: { snapshot, importGroups: () => snapshot, dispatch: () => snapshot },
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${loose.id}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  return { lead, loose, router };
}

it("lists a thread under one of its arcs, names the others, and opens it from what it needs", async () => {
  await using stack = new AsyncDisposableStack();
  const { lead, loose, router } = await mountArcs(stack);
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
