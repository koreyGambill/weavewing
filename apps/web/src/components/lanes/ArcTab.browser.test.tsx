import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import {
  EnvironmentId,
  GoalReviewId,
  GroupId,
  GroupMembershipId,
  ProjectId,
  ThreadId,
  type GoalLaneState,
  type Group,
  type GroupMembership,
} from "@weave/contracts";
import { useAtomSet } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { render } from "../../../test/render";

const HERE = EnvironmentId.make("here");
const LAPTOP = EnvironmentId.make("laptop");
const at = "2026-12-01T00:00:00.000Z";
const idOf = (id: number) => GroupId.make(`00000000-0000-4000-8000-00000000000${id}`);
const group = (id: number, name: string, parent: number | null): Group => ({
  id: idOf(id),
  name,
  parentId: parent === null ? null : idOf(parent),
  homeProject: { environmentId: HERE, projectId: ProjectId.make("project") },
  kind: parent === null ? "initiative" : "goal",
  order: id,
  notes: "",
  notesEditedAt: null,
  status: null,
  statusChangedAt: null,
  leadThread: null,
  briefRef: null,
  trackerLinks: [],
  createdAt: at,
  updatedAt: at,
});
const thread = (id: string, environmentId = HERE) =>
  ({
    environmentId,
    id: ThreadId.make(id),
    title: `Thread ${id}`,
    archivedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    createdAt: at,
    updatedAt: at,
    latestRun: null,
    runtime: null,
    hasQueuedRun: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    lineage: { parentThreadId: null, rootThreadId: id },
    waiting: [],
  }) as unknown as EnvironmentThreadShell;
const state = (id: number, lanes: GoalLaneState["lanes"], ...roots: string[]): GoalLaneState => ({
  goalId: idOf(id),
  lanes,
  last: null,
  unfixed: 0,
  running: [],
  roots: roots.map((root) => ThreadId.make(root)),
});

const REVIEW = {
  id: GoalReviewId.make("00000000-0000-4000-8000-000000000008"),
  question: "Does the refund page read well?",
  offeredAt: at,
};
/** What the server sends: new as a whole each time. */
const groupsWith = (...memberships: GroupMembership[]) => [
  {
    environmentId: HERE,
    state: {
      kind: "readable" as const,
      result: AsyncResult.success({
        sequence: 1,
        memberships,
        groups: [
          group(1, "Orders", null),
          group(2, "Warn drivers", 1),
          { ...group(3, "Refunds", 1), openReviews: [REVIEW] },
        ],
      }),
    },
  },
];
const groupsAtom = Atom.make(groupsWith());
vi.mock(import("../../state/groups"), async (original) => ({
  ...(await original()),
  connectedGroupReadStatesAtom: groupsAtom as never,
}));
const THREADS = [thread("one"), thread("two"), thread("talk"), thread("laptop", LAPTOP)];
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useThreadShells: () => THREADS,
}));
const SCOPE = { live: new Set([HERE, LAPTOP]), questionsOn: [HERE, LAPTOP] };
vi.mock(import("../initiative/state"), async (original) => ({
  ...(await original()),
  useInitiativesEnabled: () => true,
  useGoalRequestScope: () => SCOPE,
}));
vi.mock(import("../initiative/ArcPage"), () => ({
  ArcPage: ({ section }) => <p>Arc page of {section?.split(":")[4] || "the list"}</p>,
}));
const lanesAtom = Atom.make<GoalLanesRead>({
  states: new Map([
    [
      `${HERE}:${idOf(2)}`,
      {
        ...state(2, ["build", "review"], "one", "two"),
        last: { kind: "implementation", at, reported: true },
      },
    ],
    [`${HERE}:${idOf(3)}`, state(3, [])],
  ]),
  loading: false,
  failed: [],
  lastKnown: [],
  checking: [],
});
vi.mock(import("./lanesState"), async (original) => ({
  ...(await original()),
  goalLanesAtom: lanesAtom,
}));

import { arcSection, type ArcSection } from "../initiative/arcSection";
import type { GoalLanesRead } from "./lanes.logic";
// After the values above, which the mocked modules read as they load.
const { ArcTab } = await import("./ArcTab");

function Tab({ first = null }: { first?: ArcSection | null }) {
  const [section, setSection] = useState(first);
  const [linked, setLinked] = useState(first !== null);
  return (
    <div style={{ width: 1000, height: 800, display: "flex" }}>
      <ArcTab
        inHistory={false}
        section={section}
        onSection={setSection}
        onLinkShown={linked ? () => setLinked(false) : undefined}
      />
    </div>
  );
}

/** Starts from what this browser remembers of the Arc tab, and forgets it afterwards. */
function remembered(shows: "list" | "lanes") {
  const key = "weave:arc-lanes";
  localStorage.setItem(key, JSON.stringify({ shows, view: "arcs", open: {} }));
  return { [Symbol.dispose]: () => localStorage.removeItem(key) };
}

it("opens a goal from the lanes and returns to them as they were", async () => {
  using _choice = remembered("list");
  await using screen = await render(<Tab />);
  await expect.element(screen.getByText("Arc page of the list")).toBeVisible();
  await screen.getByRole("button", { name: "Lanes" }).click();
  await screen.getByRole("button", { name: "All goals" }).click();
  await screen.getByRole("button", { name: "Warn drivers" }).click();
  await expect.element(screen.getByText(`Arc page of ${idOf(2)}`)).toBeVisible();
  await screen.getByRole("button", { name: "Lanes" }).click();
  await expect
    .element(screen.getByRole("button", { name: "All goals" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByRole("button", { name: "Warn drivers" })).toBeVisible();
});

it("puts a goal under both its threads, and apart what has no thread or no goal", async () => {
  using _choice = remembered("list");
  await using screen = await render(<Tab />);
  await screen.getByRole("button", { name: "Lanes" }).click();
  await screen.getByRole("button", { name: "By thread" }).click();
  for (const name of ["Thread one", "Thread two"])
    await expect
      .element(screen.getByRole("region", { name }).getByRole("button", { name: "Warn drivers" }))
      .toBeVisible();
  const orphans = screen.getByRole("region", { name: "No open thread" });
  await expect
    .element(
      orphans
        .getByRole("region", { name: "No stage yet" })
        .getByRole("button", { name: "Refunds" }),
    )
    .toBeVisible();
  await expect
    .element(
      screen
        .getByRole("region", { name: "Conversations" })
        .getByRole("link", { name: "Thread talk" }),
    )
    .toBeVisible();
});

it("shows the list for an arc that a link asks for, until the lanes are wanted again", async () => {
  using _choice = remembered("lanes");
  await using screen = await render(<Tab first={arcSection(HERE, idOf(1))} />);
  await expect.element(screen.getByText("Arc page of the list")).toBeVisible();
  await screen.getByRole("button", { name: "Lanes" }).click();
  await expect.element(screen.getByRole("button", { name: "Warn drivers" })).toBeVisible();
});

function Refresh() {
  const read = useAtomSet(lanesAtom);
  return (
    <>
      <button onClick={() => read((lanes) => ({ ...lanes, lastKnown: [HERE] }))}>Fails</button>
      <button onClick={() => read((lanes) => ({ ...lanes, lastKnown: [] }))}>Works</button>
    </>
  );
}

it("says that the lanes are as last known after a refresh failed, until one works", async () => {
  using _choice = remembered("lanes");
  await using screen = await render(
    <>
      <Refresh />
      <Tab />
    </>,
  );
  const card = screen.getByRole("region", { name: "Orders" });
  await expect.element(card.getByText("Built", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Fails" }).click();
  await expect.element(card.getByText("Last known: built")).toBeVisible();
  await expect.element(screen.getByText(/so they stand as last known/)).toBeVisible();
  await screen.getByRole("button", { name: "Works" }).click();
  await expect.element(card.getByText("Built", { exact: true })).toBeVisible();
  await expect.element(screen.getByText(/as last known/)).not.toBeInTheDocument();
});

const onLaptop: GroupMembership = {
  id: GroupMembershipId.make("00000000-0000-4000-8000-000000000009"),
  groupId: idOf(3),
  thread: { environmentId: LAPTOP, threadId: ThreadId.make("laptop") },
  relation: "member",
  order: 0,
  addedBy: { kind: "user" },
  createdAt: at,
  updatedAt: at,
};
function Links() {
  const receive = useAtomSet(groupsAtom);
  return (
    <>
      <button onClick={() => receive(groupsWith(onLaptop))}>Link</button>
      <button onClick={() => receive(groupsWith())}>Unlink</button>
    </>
  );
}

// Both computers answer in full, so an idle link changes nothing that a kept arc view compares.
it("moves a goal when only its links change, to and from a thread on another computer", async () => {
  using _choice = remembered("lanes");
  await using screen = await render(
    <>
      <Links />
      <Tab />
    </>,
  );
  await screen.getByRole("button", { name: "By thread" }).click();
  const goalIn = (name: string) =>
    screen.getByRole("region", { name }).getByRole("button", { name: "Refunds" });
  await expect.element(goalIn("No open thread")).toBeVisible();
  await screen.getByRole("button", { name: "Link", exact: true }).click();
  await expect.element(goalIn("Thread laptop")).toBeVisible();
  await expect.element(goalIn("No open thread")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Unlink" }).click();
  await expect.element(goalIn("No open thread")).toBeVisible();
  await expect.element(goalIn("Thread laptop")).not.toBeInTheDocument();
});

it("shows an offered review on its card without asking for the user", async () => {
  using _choice = remembered("lanes");
  await using screen = await render(<Tab />);
  const card = screen.getByRole("article").filter({ hasText: "Refunds" });
  await expect.element(card).toHaveTextContent("RefundsNobody has started it");
  // Its press opens the review, and not the goal under it.
  await card.getByRole("button", { name: "1 review offered, open" }).click();
  await expect.element(card).toBeVisible();
  await expect.element(card.getByRole("img", { name: "Needs you" })).not.toBeInTheDocument();
});
