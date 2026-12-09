import { Atom } from "effect/reactivity";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  EnvironmentId,
  GroupId,
  GroupMembershipId,
  ProjectId,
  ThreadId,
  type Group,
  type GroupProjection,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { Route as InitiativeRoute } from "../../routes/_chat.initiatives.$groupId";
import { GoalsStrip } from "./GoalsStrip";
import "../../index.css";

const fixture = vi.hoisted(() => ({
  projection: null as GroupProjection | null,
  canEdit: true,
}));

vi.mock("./state", async () => ({
  useGroupProjection: () => ({ data: fixture.projection }),
  useCanEditGoals: () => fixture.canEdit,
  useGoalMutation: () => ({
    allowed: fixture.canEdit,
    pending: false,
    error: null,
    change: vi.fn(),
  }),
  groupHistory: Object.assign(
    (options: { input: { beforeSequence?: number } }) => options.input.beforeSequence ?? "latest",
    { permissionAtom: () => Atom.make(true) },
  ),
  groupSubscription: () => "groups",
}));

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (key: string | number) => {
    if (key === "groups") return { data: fixture.projection };
    const sequence = key === "latest" ? 2 : 1;
    const goal = fixture.projection?.groups[1];
    return {
      data: {
        entries: [
          {
            sequence,
            occurredAt: "2026-12-09T00:00:00.000Z",
            changes: [
              {
                entity: "group",
                before: sequence === 2 ? goal : null,
                after: sequence === 2 ? { ...goal, status: "done" } : goal,
              },
            ],
          },
        ],
        nextBeforeSequence: sequence === 2 ? 2 : null,
      },
    };
  },
}));

const environmentId = EnvironmentId.make("local");
const leadId = ThreadId.make("lead");
const helperId = ThreadId.make("helper");
const otherId = ThreadId.make("other");
const initiativeId = GroupId.make("50000000-0000-4000-8000-000000000001");
const goalId = GroupId.make("50000000-0000-4000-8000-000000000002");
const projectId = ProjectId.make("project");
const timestamp = "2026-12-09T00:00:00.000Z";
const initiative: Group = {
  id: initiativeId,
  name: "Improve the workflow and tools",
  parentId: null,
  kind: "initiative",
  order: 0,
  homeProject: { environmentId, projectId },
  notes: "Make it clear how work progresses.",
  notesEditedAt: timestamp,
  status: "active",
  statusChangedAt: timestamp,
  leadThread: { environmentId, threadId: leadId },
  briefRef: null,
  trackerLinks: [],
  createdAt: timestamp,
  updatedAt: timestamp,
};
const goal: Group = {
  ...initiative,
  id: goalId,
  kind: "goal",
  parentId: initiativeId,
  name: "Simplify navigation",
  notes: "The first draft is ready for review.",
  status: null,
  leadThread: null,
};
const shells = [
  { id: leadId, title: "Workflow lead", lineage: {}, updatedAt: timestamp },
  {
    id: helperId,
    title: "Build navigation",
    lineage: { relationshipToParent: "subagent" },
    updatedAt: "2026-12-09T01:00:00.000Z",
  },
  { id: otherId, title: "Other thread", lineage: {}, updatedAt: timestamp },
].map((shell) => ({ ...shell, environmentId, projectId, runtime: null }));

vi.mock("../../state/entities", async (original) => ({
  ...(await original()),
  useThreadShell: (ref: { threadId: ThreadId } | null) =>
    shells.find((shell) => shell.id === ref?.threadId),
  useThreadShells: () => shells,
  useProjects: () => [{ id: projectId, environmentId, title: "Example project" }],
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useConnectedEnvironmentIds: () => [environmentId],
}));

function setup() {
  fixture.canEdit = true;
  fixture.projection = {
    sequence: 2,
    groups: [initiative, goal],
    memberships: [
      {
        id: GroupMembershipId.make("50000000-0000-4000-8000-000000000003"),
        groupId: goalId,
        thread: { environmentId, threadId: helperId },
        relation: "member",
        order: 0,
        addedBy: { kind: "user" },
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ],
  };
  return {
    [Symbol.dispose]() {
      fixture.projection = null;
    },
  };
}

it("opens goal detail in a 300 px tile and flags a stale summary", async () => {
  using _fixture = setup();
  const container = document.createElement("div");
  container.style.width = "300px";
  await using screen = await render(
    <GoalsStrip environmentId={environmentId} threadId={leadId} />,
    { container },
  );
  await expect.element(screen.getByText(goal.notes, { exact: false })).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Build navigation" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Expand goals" }).click();
  await expect.element(screen.getByRole("link", { name: "Build navigation" })).toBeVisible();
  await expect.element(screen.getByLabelText("Stale summary")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Add goal" })).toBeVisible();
});

it("shows a quiet helping line for a subagent and nothing for an unrelated thread", async () => {
  using _fixture = setup();
  await using screen = await render(
    <GoalsStrip environmentId={environmentId} threadId={helperId} />,
  );
  await expect.element(screen.getByRole("paragraph").filter({ hasText: "Helping:" })).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: goal.name }))
    .toHaveAttribute("href", `/local/lead?focusGoal=${goalId}`);
  await expect
    .element(screen.getByRole("region", { name: "Initiative goals" }))
    .not.toBeInTheDocument();
  await screen.rerender(<GoalsStrip environmentId={environmentId} threadId={otherId} />);
  await expect
    .element(screen.getByRole("paragraph").filter({ hasText: "Helping:" }))
    .not.toBeInTheDocument();
});

it("pages through history newest first", async () => {
  using _fixture = setup();
  await using screen = await render(<GoalsStrip environmentId={environmentId} threadId={leadId} />);
  await screen.getByRole("button", { name: "History" }).click();
  await expect.element(screen.getByText("Marked done", { exact: false })).toBeVisible();
  await screen.getByRole("button", { name: "Older" }).click();
  await expect.element(screen.getByText("Goal added", { exact: false })).toBeVisible();
  await screen.getByRole("button", { name: "Newer" }).click();
  await expect.element(screen.getByText("Marked done", { exact: false })).toBeVisible();
});

it("renders the initiative route with read access and gates edits", async () => {
  using _fixture = setup();
  fixture.canEdit = false;
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      InitiativeRoute.update({
        id: "/initiatives/$groupId",
        path: "/initiatives/$groupId",
        getParentRoute: () => root,
      } as Parameters<typeof InitiativeRoute.update>[0]),
    ]),
    disableGlobalCatchBoundary: true,
    history: createMemoryHistory({ initialEntries: [`/initiatives/${initiativeId}`] }),
  });
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await expect.element(screen.getByRole("heading", { name: initiative.name })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: goal.name })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Add goal" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: `Actions for ${goal.name}` }))
    .not.toBeInTheDocument();
});

it("only expands the strip for a goal in that initiative", async () => {
  using _fixture = setup();
  const root = createRootRoute({
    validateSearch: (search: Record<string, unknown>) => ({
      focusGoal: typeof search.focusGoal === "string" ? search.focusGoal : "",
    }),
    component: () => <GoalsStrip environmentId={environmentId} threadId={leadId} />,
  });
  const router = createRouter({
    routeTree: root,
    disableGlobalCatchBoundary: true,
    history: createMemoryHistory({ initialEntries: [`/?focusGoal=${initiativeId}`] }),
  });
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await expect.element(screen.getByRole("button", { name: "Expand goals" })).toBeVisible();
});
