import { createMemoryHistory } from "@tanstack/react-router";
import { ProjectId, GroupId, GroupMembershipId, type Group } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";

import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

it("maps shared initiative leads and goal memberships, with finished goals and project filtering", async () => {
  await page.viewport(1280, 900);
  const lead = { ...threadWithHistory("shared", 1), title: "Release coordinator" };
  const helper = { ...threadWithHistory("helper", 1), title: "Artifact helper" };
  const remote = { ...threadWithHistory("other", 1), projectId: ProjectId.make("other") };
  const project = { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID };
  const at = "2026-01-01T00:00:00.000Z";
  const group = (id: number, fields: Partial<Group>): Group => ({
    id: GroupId.make(`00000000-0000-4000-8000-${String(id).padStart(12, "0")}`),
    name: `Initiative ${id}`,
    parentId: null,
    kind: "initiative",
    order: id,
    homeProject: project,
    notes: "",
    notesEditedAt: null,
    status: "active",
    statusChangedAt: null,
    leadThread: { environmentId: ENVIRONMENT_ID, threadId: lead.id },
    briefRef: null,
    trackerLinks: [],
    createdAt: at,
    updatedAt: at,
    ...fields,
  });
  const initiatives = [
    group(1, { name: "Release workflow" }),
    group(2, { name: "Desktop reliability" }),
    group(3, { name: "Provider diagnostics" }),
    group(4, {
      name: "Docs refresh",
      homeProject: { ...project, projectId: remote.projectId },
      leadThread: { environmentId: ENVIRONMENT_ID, threadId: remote.id },
    }),
  ];
  const names = [
    "Build artifacts",
    "Ship test channel",
    "Verify upgrade",
    "Restore windows",
    "Check reconnect",
    "Trace startup",
    "Update quickstart",
  ];
  const goals = names.map((name, index) =>
    group(10 + index, {
      kind: "goal",
      name,
      parentId: initiatives[index < 3 ? 0 : index < 5 ? 1 : index < 6 ? 2 : 3]!.id,
      leadThread: index === 0 ? { environmentId: ENVIRONMENT_ID, threadId: helper.id } : null,
      status: index === 1 ? "needs_you" : index === 2 ? null : "active",
    }),
  );
  const done = group(20, {
    kind: "goal",
    name: "Publish checklist",
    parentId: initiatives[0]!.id,
    status: "done",
  });
  const snapshot = {
    sequence: 1,
    groups: [...initiatives, ...goals, done],
    memberships: [
      {
        id: GroupMembershipId.make("00000000-0000-4000-8000-000000000100"),
        groupId: goals[1]!.id,
        thread: { environmentId: ENVIRONMENT_ID, threadId: lead.id },
        relation: "member" as const,
        order: 0,
        addedBy: { kind: "user" as const },
        createdAt: at,
        updatedAt: at,
      },
    ],
  };
  using _environment = installFakeEnvironment([lead, helper, remote], {
    groups: { snapshot, dispatch: () => snapshot, importGroups: () => snapshot },
    extraProjects: [{ id: remote.projectId, title: "Docs project" }],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: at,
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${lead.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(screen.getByText("Answer 0 for shared.", { exact: false })).toBeVisible();
  await screen.getByRole("link", { name: "Open in Workmap" }).click();
  await expect.element(screen.getByRole("region", { name: "Release workflow" })).toBeVisible();
  expect(router.state.location.search).toMatchObject({
    initiative: `${ENVIRONMENT_ID}:${initiatives[0]!.id}`,
  });
  const canvasNode = screen.container.querySelector('[aria-label="Workmap canvas"]');
  expect(canvasNode).not.toBeNull();
  const canvas = page.elementLocator(canvasNode!);
  expect([...canvas.element().querySelectorAll("h3")].map((node) => node.textContent)).toEqual(
    initiatives.map(({ name }) => name),
  );
  expect([...canvas.element().querySelectorAll("h4")].map((node) => node.textContent)).toEqual(
    names,
  );
  const release = canvas.getByRole("region", { name: "Release workflow" });
  const goal = (name: string) => release.getByRole("region", { name });
  const override = goal("Build artifacts");
  await expect.element(override.getByRole("link", { name: "Artifact helper lead" })).toBeVisible();
  expect(override.getByRole("link", { name: "Release coordinator" }).elements()).toHaveLength(0);
  expect(release.getByRole("link", { name: "Release coordinator lead" }).elements()).toHaveLength(
    2,
  );
  const needsYou = goal("Ship test channel").getByRole("img", { name: "needs you" });
  await expect.element(needsYou).toHaveClass("bg-warning");
  expect(goal("Verify upgrade").getByRole("img").elements()).toHaveLength(0);
  const finished = release.getByText(done.name, { exact: true });
  expect(finished.elements()).toHaveLength(0);
  await userEvent.click(release.getByRole("button", { name: "1 finished goal", exact: true }));
  await expect.element(finished).toBeVisible();
  await userEvent.click(release.getByRole("button", { name: "1 finished goal", exact: true }));
  expect(finished.elements()).toHaveLength(0);

  await userEvent.click(screen.getByRole("button", { name: "Project: All projects" }));
  await userEvent.click(page.getByRole("menuitemradio", { name: "Docs project" }));
  await expect.element(release).not.toBeInTheDocument();
  await expect.element(canvas.getByRole("heading", { name: "Docs refresh" })).toBeVisible();

  await page.viewport(1280, 430);
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: remote.id },
    }),
  );
  await screen.getByRole("link", { name: "Open in Workmap" }).click();
  const target = screen.getByRole("region", { name: "Docs refresh" });
  await expect.element(target).toBeVisible();
  await vi.waitFor(() => {
    const scroller = screen.getByRole("group", { name: "Workmap canvas" }).element();
    expect(scroller.scrollTop).toBeGreaterThan(0);
    expect(target.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      scroller.getBoundingClientRect().bottom,
    );
  });
});
