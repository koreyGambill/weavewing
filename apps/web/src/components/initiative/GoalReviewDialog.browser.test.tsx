import { createMemoryHistory } from "@tanstack/react-router";
import {
  GoalReviewId,
  GroupError,
  GroupId,
  ThreadId,
  WS_METHODS,
  type GoalReview,
  type GoalReviewAnswer,
  type Group,
  type GroupCommand,
  type GroupProjection,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "../../AppRoot";
import "../ChatView";
import "../../index.css";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { getRouter } from "../../router";
import { environmentSession } from "../../state/session";
import { useToolSidebarStore } from "../../toolSidebarStore";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  publishGroups,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { useGoalReviewStore } from "./goalReviews";

vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const at = "2026-03-17T19:00:00.000Z";

function review(question: string, pictures: readonly string[] = []): GoalReview {
  return {
    id: GoalReviewId.make(randomUUID()),
    offeredAt: at,
    offeredBy: {
      thread: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("lead") },
      title: "Lead thread",
      glyphSeed: null,
      subagent: false,
    },
    offer: {
      question,
      files: pictures.map((name) => ({ name, attachmentId: name })),
      results: [],
      proven: ["Tests pass"],
      unproven: ["Not tried outside"],
    },
    state: "open",
    closedAt: null,
    answer: null,
  };
}

/** Opens a goal that offers these reviews, on a host that takes answers as the server does. */
async function openGoal(offered: readonly GoalReview[]) {
  const arcId = GroupId.make(randomUUID());
  const goalId = GroupId.make(randomUUID());
  const group = (id: GroupId, name: string, more: Partial<Group>): Group => ({
    id,
    name,
    parentId: null,
    kind: "initiative",
    order: 0,
    homeProject: { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
    notes: "",
    notesEditedAt: null,
    status: "active",
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: at,
    updatedAt: at,
    ...more,
  });
  let reviews = [...offered];
  const snapshot = (sequence: number): GroupProjection => ({
    sequence,
    memberships: [],
    groups: [
      group(arcId, "Arc", {}),
      group(goalId, "Goal", {
        kind: "goal",
        parentId: arcId,
        openReviews: reviews.flatMap(({ id, state, offer }) =>
          state === "open" ? [{ id, question: offer.question, offeredAt: at }] : [],
        ),
      }),
    ],
  });
  const answers: GoalReviewAnswer[] = [];
  const live = {
    snapshot: snapshot(1),
    importGroups: () => live.snapshot,
    dispatch: ({ commands }: { readonly commands: readonly GroupCommand[] }) => {
      for (const command of commands) {
        if (command.type !== "group.answer-review") continue;
        const { reviewId, answer } = command;
        answers.push(answer);
        reviews = reviews.map((entry) =>
          entry.id === reviewId ? { ...entry, state: "answered", closedAt: at, answer } : entry,
        );
      }
      live.snapshot = snapshot(live.snapshot.sequence + 1);
      return live.snapshot;
    },
  };
  const parts = [
    installFakeEnvironment([threadWithHistory("lead", 1)], { groups: live }),
    answerRpc(WS_METHODS.groupsGoalReviews, () => Effect.succeed({ reviews })),
    answerRpc(WS_METHODS.groupsGoalPhases, () =>
      Effect.succeed({ phases: [], earlier: 0, more: false }),
    ),
    answerRpc(WS_METHODS.assetsCreateUrl, () =>
      Effect.succeed({
        relativeUrl: "/favicon.ico",
        expiresAt: Date.parse("2099-01-01T00:00:00.000Z"),
      }),
    ),
  ];
  const refuseNext = () => {
    const refused = answerRpc(WS_METHODS.groupsDispatch, () => {
      refused[Symbol.dispose]();
      return Effect.fail(new GroupError({ reason: "review-closed" }));
    });
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    initiativesEnabled: true,
    onboardingCompletedAt: at,
  });
  useGoalReviewStore.setState(useGoalReviewStore.getInitialState());
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  useToolSidebarStore.persist.clearStorage();
  await page.viewport(1400, 900);
  const url = `/initiatives/${arcId}?initiativeEnvironment=${ENVIRONMENT_ID}&goal=${goalId}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [url] }));
  await router.load();
  const screen = await render(<AppRoot router={router} />, { router: false });
  await act(() => appAtomRegistry.refresh(environmentSession.sessionStateAtom(ENVIRONMENT_ID)));
  return {
    answers,
    refuseNext,
    /** Ends a review as the user on another device, or its agent, does. */
    async endElsewhere(id: GoalReview["id"], state: "answered" | "withdrawn") {
      reviews = reviews.map((entry) =>
        entry.id === id
          ? {
              ...entry,
              state,
              closedAt: at,
              answer: state === "answered" ? { kind: "good" } : null,
            }
          : entry,
      );
      await act(() => publishGroups(snapshot(live.snapshot.sequence + 1)));
    },
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      for (const part of parts.toReversed()) part[Symbol.dispose]();
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
}

const offers = () => page.getByRole("button", { name: /^Review: / });
const openReview = (question: string) =>
  page.getByRole("button", { name: `Review: ${question}`, exact: true }).click();
const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
const heading = (question: string) => page.getByRole("heading", { name: question, exact: true });
const note = (name: string) => page.getByRole("textbox", { name, exact: true });
const pin = (number: number) => page.getByRole("button", { name: new RegExp(`^Pin ${number}\\.`) });
const picture = (name: string) => page.getByRole("img", { name, exact: true });

it("starts with the chosen review, and sends what is off with its pins", async () => {
  await using goal = await openGoal([review("Is it clear?"), review("Is it kind?", ["Card"])]);
  await openReview("Is it kind?");
  await expect.element(heading("Is it kind?")).toBeVisible();
  await expect.element(page.getByText("Review 1 of 2")).toBeVisible();
  await expect.element(page.getByText("Tests pass")).toBeVisible();
  await expect.element(page.getByText("Not tried outside")).toBeVisible();

  await press("Something is off");
  // There is nothing to send yet.
  await expect.element(page.getByRole("button", { name: "Send to the agent" })).toBeDisabled();
  await picture("Card").click();
  await expect.element(note("Note 1")).toHaveFocus();
  await userEvent.keyboard("Too cold");
  await note("General note").fill("The rest is fine.");
  await press("Send to the agent");
  await expect.element(heading("Is it clear?")).toBeVisible();
  expect(goal.answers).toEqual([
    {
      kind: "off",
      pins: [{ file: 0, x: expect.any(Number), y: expect.any(Number), note: "Too cold" }],
      note: "The rest is fine.",
    },
  ]);
});

it("moves on only once an answer is taken, and ends after the last review", async () => {
  await using goal = await openGoal([review("Is it clear?"), review("Is it quick?")]);
  await openReview("Is it clear?");
  goal.refuseNext();
  await press("Looks good");
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("That review was already answered or withdrawn.");
  await expect.element(heading("Is it clear?")).toBeVisible();
  await press("Looks good");
  await expect.element(heading("Is it quick?")).toBeVisible();
  await press("No need");

  await expect.element(heading("That was everything")).toBeVisible();
  await press("Done");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(offers().first()).not.toBeInTheDocument();
  expect(goal.answers).toEqual([{ kind: "good" }, { kind: "no_need" }]);
});

it("keeps a pin with its picture, and an unsent note when the review is closed", async () => {
  await using goal = await openGoal([review("Is it clear?", ["Night", "Day"])]);
  await openReview("Is it clear?");
  await press("Something is off");
  await picture("Night").click();
  await userEvent.keyboard("Too dark");
  await expect.element(pin(1)).toBeVisible();

  await press("Day");
  await expect.element(picture("Day")).toBeVisible();
  await expect.element(pin(1)).not.toBeInTheDocument();
  // Going to a note shows what it is about.
  await note("Note 1").click();
  await expect.element(picture("Night")).toBeVisible();
  await expect.element(pin(1)).toBeVisible();

  await press("Close");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(goal.answers).toEqual([]);
  await openReview("Is it clear?");
  await expect.element(note("Note 1")).toHaveValue("Too dark");
  await expect.element(pin(1)).toBeVisible();
});

it("says when a review ends elsewhere, and keeps what the user wrote", async () => {
  const [mine, theirs] = [review("Is it clear?"), review("Is it quick?")];
  await using goal = await openGoal([mine, theirs]);
  await openReview("Is it clear?");
  await press("Something is off");
  await note("General note").fill("Too dark");
  await goal.endElsewhere(mine.id, "answered");
  await expect
    .element(page.getByText(/answered elsewhere\. Your notes were not sent/))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Send to the agent" }))
    .not.toBeInTheDocument();
  await expect.element(note("General note")).toHaveValue("Too dark");
  await expect.element(page.getByRole("button", { name: "Copy my notes" })).toBeVisible();
  await press("Continue");

  await expect.element(heading("Is it quick?")).toBeVisible();
  await goal.endElsewhere(theirs.id, "withdrawn");
  await expect.element(page.getByText("The agent took this review back.")).toBeVisible();
  await press("Continue");
  await expect.element(heading("That was everything")).toBeVisible();
  expect(goal.answers).toEqual([]);
});

it("goes back and forward between reviews, past those that are answered", async () => {
  await using _goal = await openGoal([
    review("Is it clear?"),
    review("Is it quick?"),
    review("Is it kind?"),
  ]);
  await openReview("Is it clear?");
  await expect.element(page.getByRole("button", { name: "Previous review" })).toBeDisabled();
  await press("Next review");
  await expect.element(page.getByText("Review 2 of 3")).toBeVisible();
  await press("Looks good");
  await expect.element(heading("Is it kind?")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Next review" })).toBeDisabled();
  await press("Previous review");
  await expect.element(heading("Is it clear?")).toBeVisible();
});

it("sets, moves and removes a pin without a pointer", async () => {
  await using _goal = await openGoal([review("Is it clear?", ["Night"])]);
  await openReview("Is it clear?");
  const enter = async (name: string) => {
    const button = page.getByRole("button", { name, exact: true });
    await expect.element(button).toBeVisible();
    await act(() => (button.element() as HTMLElement).focus());
    await userEvent.keyboard("{Enter}");
  };
  await enter("Something is off");
  await enter("Add a pin");
  await expect.element(note("Note 1")).toHaveFocus();
  const place = () => {
    const { left, top } = (pin(1).element() as HTMLElement).style;
    return [Number.parseFloat(left), Number.parseFloat(top)] as const;
  };
  const [left, top] = place();
  await act(() => (pin(1).element() as HTMLElement).focus());
  await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowUp}");
  await expect.poll(() => place()[0]).toBeGreaterThan(left);
  expect(place()[1]).toBeLessThan(top);
  await expect.element(pin(1)).toHaveFocus();
  await userEvent.keyboard("{Delete}");
  await expect.element(note("Note 1")).not.toBeInTheDocument();
});

it("shows a picture large over the review, and only while no pins are being set", async () => {
  await using _goal = await openGoal([review("Is it clear?", ["Night", "Day"])]);
  await openReview("Is it clear?");
  // The viewer alone counts its pictures under them.
  const viewer = page.getByText(/\(\d\/2\)/);
  await press("Look at Night closely");
  await expect.element(viewer).toBeVisible();
  await expect.element(picture("Night")).toBeVisible();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(picture("Day")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(viewer).not.toBeInTheDocument();
  await expect.element(heading("Is it clear?")).toBeVisible();

  await press("Something is off");
  await expect
    .element(page.getByRole("button", { name: "Look at Night closely" }))
    .not.toBeInTheDocument();
  await picture("Night").click();
  await expect.element(pin(1)).toBeVisible();
  await expect.element(viewer).not.toBeInTheDocument();
});
