import { createMemoryHistory } from "@tanstack/react-router";
import {
  ProjectId,
  GroupId,
  GoalCheckId,
  GroupMembershipId,
  type Group,
  type ThreadId,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { openCommandPalette } from "~/commandPaletteBus";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useToolSidebarStore } from "~/toolSidebarStore";
import { useWaitingToolStore } from "~/components/questions/waitingToolState";
import { initiativeSection, openThreadInWorkmap } from "~/views/workmap/openInWorkmap";
import { WORK_TABS } from "~/components/ToolSidebar.logic";

import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  setFakeServerSettings,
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

function workflowFixture() {
  localStorage.removeItem("weave:workmap:scope:v1");
  localStorage.removeItem("weave:workmap:panel-scope:v1");
  const lead = { ...threadWithHistory("shared", 8), title: "Release coordinator" };
  const buildArtifacts = GroupId.make("00000000-0000-4000-8000-000000000010");
  const helper = {
    ...threadWithHistory("helper", 1),
    title: "Artifact helper",
    subagentOf: lead.id,
    shell: {
      latestRunStartedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
      latestRunCompletedAt: DateTime.makeUnsafe("2026-01-01T00:00:03.000Z"),
    },
  };
  const reviewer = {
    ...threadWithHistory("reviewer", 1),
    title: "Artifact reviewer",
    shell: {
      latestRunStartedAt: DateTime.makeUnsafe("2026-01-01T00:00:02.000Z"),
      latestRunCompletedAt: DateTime.makeUnsafe("2026-01-01T00:00:04.000Z"),
    },
  };
  const unknown = { ...threadWithHistory("unknown", 0), title: "Artifact observer" };
  // A tag puts a question on its goal even from a thread the goal does not link; the untagged
  // question stays in Waiting alone.
  const remote = {
    ...threadWithHistory("other", 1),
    projectId: ProjectId.make("other"),
    shell: {
      waiting: [
        {
          kind: "question" as const,
          ref: "Q1",
          key: "key-Q1",
          title: "Which runner builds the artifacts?",
          state: "open" as const,
          targetGroupId: buildArtifacts,
        },
        {
          kind: "question" as const,
          ref: "Q2",
          key: "key-Q2",
          title: "An untagged question",
          state: "open" as const,
        },
        {
          kind: "question" as const,
          ref: "Q3",
          key: "key-Q3",
          title: "Which crash logs should I collect?",
          state: "open" as const,
          targetGroupId: GroupId.make("00000000-0000-4000-8000-000000000015"),
        },
      ],
      waitingCounts: { question: 3, task: 0 },
    },
  };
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
      status: index === 1 ? "needs_you" : index === 2 ? null : index === 5 ? "blocked" : "active",
      // A reason on a status that takes none must not be labelled as a pause.
      ...(index === 0 ? { statusReason: "Leftover note" } : {}),
      ...(index === 1
        ? {
            checks: [
              {
                id: GoalCheckId.make("00000000-0000-4000-8000-000000000100"),
                title: "Review changes",
                kind: "review",
                status: "waived",
                version: 1,
                withdrawn: false,
                recordedBy: { kind: "user" },
                recordedAt: at,
              },
            ],
          }
        : {}),
      ...(index === 5 ? { statusReason: "Waiting on crash logs" } : {}),
    }),
  );
  const done = group(20, {
    kind: "goal",
    name: "Publish checklist",
    parentId: initiatives[0]!.id,
    status: "done",
  });
  const broken = group(21, {
    kind: "goal",
    name: "Keep the build small",
    parentId: initiatives[0]!.id,
    status: "done",
    keepChecking: {
      id: "watch",
      revision: 0,
      promise: "The build stays small.",
      look: "The project",
      until: "2099-01-01",
      state: "wrong",
      since: "2026-03-17",
      answers: [],
      days: [],
      falseAlarms: [],
    },
  });
  const snapshot = {
    sequence: 1,
    groups: [...initiatives, ...goals, done, broken],
    memberships: [
      ...[reviewer, unknown].map((member, index) => ({
        id: GroupMembershipId.make(`00000000-0000-4000-8000-00000000010${index + 2}`),
        groupId: buildArtifacts,
        thread: { environmentId: ENVIRONMENT_ID, threadId: member.id },
        relation: "member" as const,
        order: index + 1,
        addedBy: { kind: "user" as const },
        createdAt: at,
        updatedAt: at,
      })),

      {
        id: GroupMembershipId.make("00000000-0000-4000-8000-000000000101"),
        groupId: goals[3]!.id,
        thread: { environmentId: ENVIRONMENT_ID, threadId: helper.id },
        relation: "member" as const,
        order: 0,
        addedBy: { kind: "user" as const },
        createdAt: at,
        updatedAt: at,
      },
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
  const environment = installFakeEnvironment([lead, helper, remote, reviewer, unknown], {
    groups: { snapshot, dispatch: () => snapshot, importGroups: () => snapshot },
    extraProjects: [{ id: remote.projectId, title: "Docs project" }],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: at,
  });
  return { environment, lead, helper, remote, initiatives, names, done };
}

it("opens Workmap beside a narrow chat", async () => {
  await page.viewport(1280, 900);
  const { environment, helper } = workflowFixture();
  using _environment = environment;
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${helper.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const goalsButton = screen.getByRole("button", { name: /^Goals: / });
  const openWork = screen
    .getByRole("region", { name: "Arc goals" })
    .getByRole("button", { name: "Open in panel" });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const answer = screen.getByText("Answer 0 for helper.", { exact: false });
  await expect.element(answer).toBeVisible();
  await expect.element(goalsButton).toBeVisible();
  await act(() => {
    const button = goalsButton.element();
    if (!(button instanceof HTMLButtonElement)) throw new Error("Expected a Goals button");
    button.click();
  });
  await expect.element(screen.getByRole("link", { name: "Restore windows" })).toBeVisible();
  await page.viewport(690, 600);
  openWork.element().focus({ preventScroll: true });
  await userEvent.keyboard("{Enter}");
  const workmap = panel.getByRole("tab", { name: /Workmap/ });
  await expect.element(workmap).toBeVisible();
  await act(() => {
    workmap
      .element()
      .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
  });
  await activate(workmap);
  const flow = panel.getByRole("group", { name: "Flow threads" });
  await expect
    .element(flow.getByRole("link", { name: "Artifact helper", exact: true }))
    .toBeVisible();
  expect(flow.element().querySelector("li a")?.textContent).toBe("Artifact helper");
  expect(
    flow.getByRole("link", { name: "Artifact reviewer", exact: true }).elements(),
  ).toHaveLength(0);
  const delegation = flow.getByRole("button", { name: "Delegates to Artifact helper" });
  delegation.element().focus();
  await expect.element(delegation).toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(document.activeElement).toBe(
    flow.getByRole("link", { name: "Artifact helper", exact: true }).element().closest("li"),
  );
  const helperGoal = panel.getByRole("region", { name: "Restore windows" });
  await activate(helperGoal.getByRole("button", { name: /^Restore windows/ }));
  await expect
    .element(helperGoal.getByRole("link", { name: /^Artifact helper/ }).last())
    .toBeVisible();
  await activate(panel.getByRole("button", { name: "Workmap view: Flow" }));
  await activate(page.getByRole("menuitemradio", { name: "List" }));
  await expect.element(helperGoal.getByRole("button", { name: /^Restore windows/ })).toBeVisible();
  await activate(panel.getByRole("button", { name: "Workmap view: List" }));
  await activate(page.getByRole("menuitemradio", { name: "Flow" }));
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${helper.id}`);
  await activate(panel.getByRole("button", { name: "Close side panel" }));
  await expect.element(answer).toBeVisible();
});

it("preserves the chat draft and scroll when opening and closing Workmap", async () => {
  await page.viewport(1280, 900);
  const { environment, lead } = workflowFixture();
  using _environment = environment;
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${lead.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(screen.getByText("Answer 7 for shared.", { exact: false })).toBeVisible();
  // Goals above the composer opens Work on the initiative; the Workmap is Work's first tab.
  const goalsButton = screen.getByRole("button", { name: /^Goals: / });
  const strip = screen.getByRole("region", { name: "Arc goals" });
  const openWork = strip.getByRole("button", { name: "Open in panel" });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const getTimeline = () =>
    screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
  const timeline = getTimeline();
  const editor = screen.getByTestId("composer-editor");
  await editor.fill("Draft for the release");
  // Start from the bottom after filling the draft changes the composer height.
  await act(() => {
    timeline.scrollTop = timeline.scrollHeight;
  });
  const scrollTop = await restingAtEnd(timeline);
  expect(scrollTop).toBeGreaterThan(0);
  goalsButton.element().focus({ preventScroll: true });
  await userEvent.keyboard("{Enter}");
  await expect.element(openWork).toBeVisible();
  openWork.element().focus({ preventScroll: true });
  await userEvent.keyboard("{Enter}");
  await expect
    .element(panel.getByRole("tab", { name: /Arc/ }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(strip).toBeVisible();
  // Pressing inside the panel dismisses the unpinned quick look.
  const workmap = panel.getByRole("tab", { name: /Workmap/ });
  await expect.element(workmap).toBeVisible();
  await act(() => {
    workmap
      .element()
      .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    const tab = workmap.element();
    if (!(tab instanceof HTMLElement)) throw new Error("Expected an HTML Workmap tab");
    tab.click();
  });
  await expect.element(panel.getByRole("group", { name: "Thread flow" })).toBeVisible();
  await expect.element(strip).not.toBeInTheDocument();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${lead.id}`);
  expect(getTimeline()).toBe(timeline);
  // The timeline gives back the goal strip's space after the strip leaves.
  await vi.waitFor(() => expect(timeline.scrollTop).toBe(scrollTop));
  await expect.element(editor).toHaveTextContent("Draft for the release");
  panel.getByRole("button", { name: "Close side panel" }).element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(editor).toHaveTextContent("Draft for the release");
  expect(getTimeline()).toBe(timeline);
  await vi.waitFor(() => expect(timeline.scrollTop).toBe(scrollTop));
});

it("maps goal members and their latest runs, and filters initiatives by project", async () => {
  await page.viewport(1280, 900);
  const { environment, lead, initiatives, names, done } = workflowFixture();
  using _environment = environment;
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${lead.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await act(() =>
    useToolSidebarStore
      .getState()
      .dispatch({ type: "show", view: "work-map", section: "work-map:workmap" }),
  );
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await activate(panel.getByRole("button", { name: "Project: This thread" }));
  await activate(page.getByRole("menuitemradio", { name: "All projects", exact: true }));
  await userEvent.keyboard("{Escape}");
  const canvas = panel.getByRole("group", { name: "Workmap canvas" });
  await expect.element(canvas.getByRole("region", { name: "Release workflow" })).toBeVisible();
  expect(
    [...canvas.element().querySelectorAll("h3")].map(
      (node) => node.querySelector("span")?.textContent,
    ),
  ).toEqual(initiatives.map(({ name }) => name));
  expect(
    [...canvas.element().querySelectorAll("[data-goal-title]")].map((node) => node.textContent),
    // The one that no longer holds is not folded away with the finished one.
  ).toEqual(names.toSpliced(3, 0, "Keep the build small"));
  const release = canvas.getByRole("region", { name: "Release workflow" });
  const goal = (name: string) => release.getByRole("region", { name });
  const override = goal("Build artifacts");
  await expect
    .element(override.getByRole("link", { name: "Artifact helper" }).last())
    .toBeVisible();
  await expect.element(override.getByText(/^Latest runs/)).toBeVisible();
  await expect
    .element(
      override
        .getByRole("link", { name: "Artifact helper" })
        .last()
        .getByText("3s", { exact: true }),
    )
    .toBeVisible();
  const bar = (name: string) =>
    override
      .getByRole("link", { name })
      .last()
      .element()
      .querySelector<HTMLElement>("[data-run-interval]");
  expect(bar("Artifact helper")?.style.width).toBe("75%");
  expect(bar("Artifact reviewer")?.style.left).toBe("50%");
  expect(bar("Artifact reviewer")?.style.width).toBe("50%");
  expect(bar("Artifact observer")).toBeNull();
  await expect
    .element(
      override
        .getByRole("link", { name: "Artifact observer" })
        .last()
        .getByText("Duration unknown", { exact: true }),
    )
    .toBeVisible();
  expect(override.getByRole("link", { name: "Release coordinator" }).elements()).toHaveLength(0);
  expect(release.getByRole("link", { name: /^Release coordinator/ }).elements()).toHaveLength(1);
  const ship = goal("Ship test channel");
  const shipToggle = ship.getByRole("button", { name: /^Ship test channel/ });
  await expect.element(shipToggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(ship.getByRole("img", { name: "Review changes: waived" })).toBeVisible();
  shipToggle.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(shipToggle).toHaveAttribute("aria-expanded", "true");
  expect(ship.getByRole("img", { name: "Review changes: waived" }).elements()).toHaveLength(0);
  expect(release.getByText(/An untagged question/).elements()).toHaveLength(0);
  expect(override.getByText(/Leftover note/).elements()).toHaveLength(0);
  const blocked = canvas.getByRole("region", { name: "Trace startup" });
  // A blocked goal keeps its recorded reason beside a question tagged to it, and the question
  // decides the dot once.
  await expect.element(blocked.getByText("Blocked: Waiting on crash logs")).toBeVisible();
  await expect
    .element(blocked.getByRole("button", { name: "Answer: Which crash logs should I collect?" }))
    .toBeVisible();
  const finished = release.getByText(done.name, { exact: true });
  expect(finished.elements()).toHaveLength(0);
  const finishedToggle = release.getByRole("button", { name: "1 finished goal", exact: true });
  finishedToggle.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(finished).toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(finished.elements()).toHaveLength(0);

  await act(() => useToolSidebarStore.setState({ width: 640 }));
  const workmapStrip = screen.getByRole("group", { name: "Workmap controls" });
  const settledAction = workmapStrip.getByRole("button", { name: /settled threads/i });
  expect(
    workmapStrip.element().getBoundingClientRect().right -
      settledAction.element().getBoundingClientRect().right,
  ).toBeLessThan(12);
  await workmapStrip.getByRole("button", { name: "Project: All projects" }).click();
  const docs = page.getByRole("menuitemradio", { name: "Docs project" });
  await expect.element(docs).toBeVisible();
  docs.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(release).not.toBeInTheDocument();
  await expect.element(canvas.getByRole("region", { name: "Docs refresh" })).toBeVisible();

  await userEvent.keyboard("{Escape}");
  const panelNode = panel.element();
  // Targeting an initiative's row shows it again across projects, in the same panel.
  await act(() =>
    useToolSidebarStore.getState().dispatch({
      type: "show",
      view: "work-map",
      section: initiativeSection(ENVIRONMENT_ID, initiatives[0]!.id),
    }),
  );
  await expect.element(release).toBeVisible();
  expect(panel.element()).toBe(panelNode);
});

async function activate(control: ReturnType<typeof page.getByRole>) {
  await expect.element(control).toBeVisible();
  control.element().focus({ preventScroll: true });
  await userEvent.keyboard("{Enter}");
}

async function chooseOpenInWorkmap() {
  // The menu takes the keyboard a frame after it is drawn, and would take it back from the line.
  await expect.element(page.getByRole("menuitem", { name: "Labels", exact: true })).toHaveFocus();
  await activate(page.getByRole("menuitem", { name: "Open in Workmap" }));
}

it("follows legacy Workmap and question links", async () => {
  await page.viewport(1280, 430);
  const { environment, helper, remote, initiatives } = workflowFixture();
  using _environment = environment;
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${helper.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(screen.getByRole("button", { name: /^Goals: / })).toBeVisible();
  await act(() =>
    router.navigate({
      to: "/view/$viewId",
      params: { viewId: "thread-map" },
      search: { initiative: `${ENVIRONMENT_ID}:${initiatives[3]!.id}` },
    }),
  );
  // A link from before Workmap joined Work opens Work's Workmap tab beside the thread, on its target.
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${helper.id}`),
  );
  const workTabs = panel.getByRole("tablist", { name: "Work tabs" });
  await expect
    .element(workTabs.getByRole("tab", { name: "Workmap" }))
    .toHaveAttribute("aria-selected", "true");
  // Bitwing is off on this server, so its tab stays out of the list.
  expect(
    workTabs
      .getByRole("tab")
      .elements()
      .map((tab) => tab.getAttribute("data-work-tab")),
  ).toEqual(WORK_TABS.filter((tab) => tab !== "work-map:bitwing"));
  const target = screen.getByRole("region", { name: "Docs refresh" });
  await expect.element(target).toBeVisible();
  await vi.waitFor(() => {
    const scroller = screen.getByRole("group", { name: "Workmap canvas" }).element();
    expect(scroller.scrollTop).toBeGreaterThan(0);
    expect(target.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      scroller.getBoundingClientRect().bottom,
    );
  });

  // The tagged question opens its own row in its thread's Waiting, as its chat cannot load a card for it.
  const artifacts = screen.getByRole("region", { name: "Build artifacts" });
  artifacts
    .getByRole("button", { name: "Answer: Which runner builds the artifacts?" })
    .element()
    .focus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${remote.id}`),
  );
  await expect
    .poll(() => useWaitingToolStore.getState(), { timeout: 5_000 })
    .toMatchObject({
      tab: "questions",
      openKey: `${ENVIRONMENT_ID}:${remote.id}:questions:key-Q1`,
      openChoice: { questionId: "key-Q1" },
    });
});

it("opens a thread in the Workmap panel from the thread menu, sidebar and palette", async () => {
  await page.viewport(1280, 900);
  const lead = { ...threadWithHistory("lead", 1), title: "Release coordinator" };
  const loose = { ...threadWithHistory("loose", 8), title: "Loose thread" };
  const settled = {
    ...threadWithHistory("settled", 1),
    title: "Settled thread",
    olderSettled: true as const,
  };
  const project = { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID };
  const at = "2026-01-01T00:00:00.000Z";
  const initiative: Group = {
    id: GroupId.make("00000000-0000-4000-8000-000000000001"),
    name: "Release workflow",
    parentId: null,
    kind: "initiative",
    order: 1,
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
  };
  const snapshot = { sequence: 1, groups: [initiative], memberships: [] };
  using _environment = installFakeEnvironment([lead, loose, settled], {
    groups: { snapshot, dispatch: () => snapshot, importGroups: () => snapshot },
  });
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, onboardingCompletedAt: at });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${loose.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(screen.getByText("Answer 7 for loose.", { exact: false })).toBeVisible();
  expect(screen.getByRole("button", { name: /^Goals: / }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Open in Workmap" }).elements()).toHaveLength(0);
  const timeline = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
  const editor = screen.getByTestId("composer-editor");
  await editor.fill("Draft beside the map");
  const scrollTop = await restingAtEnd(timeline);
  expect(scrollTop).toBeGreaterThan(0);

  await activate(screen.getByRole("button", { name: `Thread actions for ${loose.title}` }));
  await chooseOpenInWorkmap();
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const canvas = panel.getByRole("group", { name: "Workmap canvas" });
  const target = (title: string) => canvas.getByRole("link", { name: title, exact: true });
  await expect.element(target(loose.title)).toHaveAttribute("data-selected");
  await expect.element(target(lead.title)).not.toHaveAttribute("data-selected");
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${loose.id}`);
  expect(timeline.scrollTop).toBe(scrollTop);
  await expect.element(editor).toHaveTextContent("Draft beside the map");
  const panelNode = panel.element();
  const workmapTab = panel
    .getByRole("tablist", { name: "Work tabs" })
    .getByRole("tab", { name: "Workmap" });
  await expect.element(workmapTab).toHaveAttribute("aria-selected", "true");
  // Leaving for another tab, a reveal brings the Workmap tab back with its target.
  await activate(panel.getByRole("tab", { name: "Environments" }));
  await expect.element(canvas).not.toBeInTheDocument();

  const leadRow = page.getByRole("button", { name: new RegExp(`^${lead.title}`) });
  // The sidebar's shift guard drops pointer presses on rows that just moved.
  await act(() => {
    leadRow
      .element()
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
  });
  await chooseOpenInWorkmap();
  await expect.element(target(lead.title)).toHaveAttribute("data-selected");
  await expect.element(target(loose.title)).not.toHaveAttribute("data-selected");
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${loose.id}`);
  await expect.element(editor).toHaveTextContent("Draft beside the map");
  expect(timeline.scrollTop).toBe(scrollTop);
  expect(panel.element()).toBe(panelNode);

  await act(() => openCommandPalette());
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill("Open in Workmap");
  const dialog = palette.element();
  await expect
    .element(palette.getByRole("option", { name: "Open in Workmap", exact: true }))
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  // Chromium can suspend the exit animation after the palette has already closed.
  await vi.waitFor(() =>
    expect(!dialog.isConnected || dialog.hasAttribute("data-closed")).toBe(true),
  );
  await act(() => {
    for (const animation of dialog.getAnimations()) animation.finish();
  });
  await expect.element(palette).not.toBeInTheDocument();
  await expect.element(target(lead.title)).not.toHaveAttribute("data-selected");
  await expect.element(target(loose.title)).toHaveAttribute("data-selected");
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${loose.id}`);
  await expect.element(editor).toHaveTextContent("Draft beside the map");
  expect(timeline.scrollTop).toBe(scrollTop);
  expect(panel.element()).toBe(panelNode);

  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: settled.id },
    }),
  );
  // Opening a thread gives its message box the keyboard, which would take it back from the title.
  await expect.element(screen.getByTestId("composer-editor")).toHaveFocus();
  await activate(screen.getByRole("button", { name: `Thread actions for ${settled.title}` }));
  await chooseOpenInWorkmap();
  await expect.element(target(settled.title)).toHaveAttribute("data-selected");

  await act(() =>
    useToolSidebarStore.getState().dispatch({
      type: "show",
      view: "work-map",
      section: `thread-map:thread:${ENVIRONMENT_ID}:missing`,
    }),
  );
  await expect
    .element(panel.getByRole("status"))
    .toHaveTextContent("This thread is not on the Workmap. It is not available on this client.");
});

/** The chat opens at its end and keeps settling there a few frames after its rows show. */
async function restingAtEnd(timeline: HTMLElement) {
  await vi.waitFor(() =>
    expect(timeline.scrollTop).toBeCloseTo(timeline.scrollHeight - timeline.clientHeight, 0),
  );
  return timeline.scrollTop;
}

/** Opens a narrow app on a long loose thread with a draft, beside the threads each case targets. */
async function mountTargets(stack: AsyncDisposableStack) {
  await page.viewport(690, 600);
  const lead = { ...threadWithHistory("lead", 1), title: "Release coordinator" };
  const finisher = { ...threadWithHistory("finisher", 1), title: "Finished helper" };
  const settled = {
    ...threadWithHistory("settled", 1),
    title: "Settled thread",
    shell: { settledOverride: "settled" as const },
  };
  const secret = {
    ...threadWithHistory("secret", 1),
    title: "Secret launch plan",
    shell: { tags: ["private"] },
  };
  const loose = {
    ...threadWithHistory("loose", 8),
    title: "Investigate flaky reconnect test on the desktop shell after sleep and resume",
  };
  const project = { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID };
  const at = "2026-01-01T00:00:00.000Z";
  const group = (id: number, fields: Partial<Group>): Group => ({
    id: GroupId.make(`00000000-0000-4000-8000-${String(id).padStart(12, "0")}`),
    name: `Group ${id}`,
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
  const initiative = group(1, { name: "Release workflow" });
  const done = group(2, {
    kind: "goal",
    name: "Publish checklist",
    parentId: initiative.id,
    leadThread: null,
    status: "done",
  });
  const snapshot = {
    sequence: 1,
    groups: [initiative, done],
    memberships: [
      {
        id: GroupMembershipId.make("00000000-0000-4000-8000-000000000101"),
        groupId: done.id,
        thread: { environmentId: ENVIRONMENT_ID, threadId: finisher.id },
        relation: "member" as const,
        order: 0,
        addedBy: { kind: "user" as const },
        createdAt: at,
        updatedAt: at,
      },
    ],
  };
  stack.use(
    installFakeEnvironment([lead, finisher, settled, secret, loose], {
      groups: { snapshot, dispatch: () => snapshot, importGroups: () => snapshot },
    }),
  );
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, onboardingCompletedAt: at });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${loose.id}`] }),
  );
  await router.load();
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(screen.getByText("Answer 7 for loose.", { exact: false })).toBeVisible();
  const timeline = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
  const editor = screen.getByTestId("composer-editor");
  await editor.fill("Draft beside the map");
  const scrollTop = await restingAtEnd(timeline);
  const open = (thread: { id: ThreadId }) =>
    act(() => openThreadInWorkmap({ environmentId: ENVIRONMENT_ID, threadId: thread.id }));
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const canvas = panel.getByRole("group", { name: "Workmap canvas" });
  const target = (title: string) => canvas.getByRole("link", { name: title, exact: true });

  return {
    router,
    timeline,
    editor,
    scrollTop,
    open,
    panel,
    canvas,
    target,
    threads: { loose, finisher, settled, secret },
    done,
  };
}

it("reveals settled and finished-goal targets and keeps a narrow target in view beside the chat", async () => {
  await using stack = new AsyncDisposableStack();
  const { router, timeline, editor, scrollTop, open, panel, canvas, target, threads, done } =
    await mountTargets(stack);
  const { loose, finisher, settled } = threads;
  await open(loose);
  const selected = target(loose.title);
  await expect.element(selected).toHaveAttribute("data-selected");
  await vi.waitFor(() => {
    const node = selected.element().getBoundingClientRect();
    const scroller = selected.element().closest(".overflow-auto")!.getBoundingClientRect();
    expect(node.left).toBeGreaterThanOrEqual(scroller.left);
    expect(node.right).toBeLessThanOrEqual(scroller.right);
    expect(node.top).toBeGreaterThanOrEqual(scroller.top);
    expect(node.bottom).toBeLessThanOrEqual(scroller.bottom);
  });

  await open(finisher);
  await expect.element(target(finisher.title)).toHaveAttribute("data-selected");
  await expect.element(canvas.getByRole("region", { name: done.name })).toBeVisible();

  await open(settled);
  await expect.element(target(settled.title)).toHaveAttribute("data-selected");
  // The toolbar folds its Settled toggle into an actions menu when the panel is narrow.
  const hideSettled = panel.getByRole("button", { name: "Hide settled threads" });
  if (hideSettled.query()?.checkVisibility()) {
    await hideSettled.click();
  } else {
    await panel.getByRole("button", { name: "Workmap actions" }).click();
    await page.getByRole("menuitem", { name: "Hide settled threads" }).click();
  }
  await expect.element(target(settled.title)).not.toBeInTheDocument();
  expect(panel.getByRole("status").elements()).toHaveLength(0);

  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${loose.id}`);
  expect(timeline.scrollTop).toBe(scrollTop);
  await expect.element(editor).toHaveTextContent("Draft beside the map");
});

it("never shows the title of a target the tag filter hides", async () => {
  await using stack = new AsyncDisposableStack();
  const { router, timeline, editor, scrollTop, open, panel, target, threads } =
    await mountTargets(stack);
  const { loose, secret } = threads;
  await open(secret);
  await expect.element(target(secret.title)).toHaveAttribute("data-selected");
  await act(() =>
    setFakeServerSettings({ hideTaggedThreads: true, hiddenThreadTags: ["private"] }),
  );
  await expect
    .element(panel.getByRole("status"))
    .toHaveTextContent("This thread is not on the Workmap. A thread tag filter hides it.");
  expect(panel.element().textContent).not.toContain(secret.title);

  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${loose.id}`);
  expect(timeline.scrollTop).toBe(scrollTop);
  await expect.element(editor).toHaveTextContent("Draft beside the map");
});
