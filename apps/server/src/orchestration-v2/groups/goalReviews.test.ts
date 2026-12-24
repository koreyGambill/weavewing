import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  GoalReviewId,
  GroupId,
  ProjectId,
  ThreadId,
  type GoalReview,
  type GoalReviewAnswer,
  type Group,
  type GroupMembershipActor,
} from "@weave/contracts";
import * as Effect from "effect/Effect";

import { decideReview, type GoalReviewCommand } from "./goalReviews.ts";

const environmentId = EnvironmentId.make("environment:test");
const agent = (thread: string) =>
  ({ kind: "thread", environmentId, threadId: ThreadId.make(thread) }) as const;
const at = "2026-01-01T08:00:00.000Z";
const goal: Group = {
  id: GroupId.make("00000000-0000-4000-8000-000000000001"),
  name: "Goal",
  parentId: GroupId.make("00000000-0000-4000-8000-000000000002"),
  homeProject: { environmentId, projectId: ProjectId.make("project") },
  kind: "goal",
  order: 0,
  notes: "",
  notesEditedAt: null,
  status: "active",
  statusChangedAt: null,
  leadThread: null,
  briefRef: null,
  trackerLinks: [],
  createdAt: at,
  updatedAt: at,
};
const id = (n: number) => GoalReviewId.make(`00000000-0000-4000-8000-00000000010${n}`);
const picture = (name: string) => ({ name, attachmentId: name });
const review = (n: number, question: string, answer: GoalReviewAnswer | null): GoalReview => ({
  id: id(n),
  offeredAt: at,
  offeredBy: { thread: agent("a"), title: "A", glyphSeed: null, subagent: true },
  offer: { question, files: [picture("one")], results: [], proven: [], unproven: [] },
  state: answer ? "answered" : "open",
  closedAt: answer ? at : null,
  answer,
});
const decide = (
  command: GoalReviewCommand,
  actor: GroupMembershipActor,
  reviews: GoalReview[] = [],
  files: string[] = [],
) =>
  decideReview({
    command,
    actor,
    goal,
    leads: false,
    mayReport: true,
    files: files.map(picture),
    results: [],
    reviews,
  }).pipe(
    Effect.map(({ change }) => change.type),
    Effect.catch(({ reason }) => Effect.succeed(reason)),
  );
const offer = (question: string): GoalReviewCommand => ({
  type: "group.offer-review",
  groupId: goal.id,
  reviewId: id(9),
  offer: { question },
});
const answer = (given: GoalReviewAnswer): GoalReviewCommand => ({
  type: "group.answer-review",
  groupId: goal.id,
  reviewId: id(1),
  answer: given,
});

it.effect("takes an offer only with one question for the user's eye", () =>
  Effect.gen(function* () {
    for (const question of ["", "Please look at this", "Clear? And fast?"])
      assert.equal(yield* decide(offer(question), agent("a")), "review-question");
    assert.equal(yield* decide(offer("Does it read clearly?"), agent("a")), "offered");
  }),
);

it.effect("lets nobody but the user answer", () =>
  Effect.gen(function* () {
    const open = [review(1, "Clear?", null)];
    for (const kind of ["good", "no_need"] as const) {
      assert.equal(yield* decide(answer({ kind }), agent("a"), open), "review-user-only");
      assert.equal(yield* decide(answer({ kind }), { kind: "user" }, open), "answered");
    }
    const empty = { kind: "off", pins: [{ file: 0, x: 0, y: 0, note: " " }], note: "" } as const;
    assert.equal(yield* decide(answer(empty), { kind: "user" }, open), "review-empty");
  }),
);

it.effect("brings an answered review back only with something new to look at", () =>
  Effect.gen(function* () {
    const dismissed = [review(1, "Clear?", { kind: "no_need" })];
    const again = (question: string, files: string[]) =>
      decide(offer(question), agent("a"), dismissed, files);
    assert.equal(yield* again("clear? ", ["one"]), "review-answered");
    assert.equal(yield* again("Clear?", []), "review-answered");
    // The same picture under other words is the same review.
    assert.equal(yield* again("Is this readable?", ["one"]), "review-answered");
    assert.equal(yield* again("Clear?", ["one", "two"]), "offered");
  }),
);

it.effect("lets an agent take back only what it offered itself", () =>
  Effect.gen(function* () {
    const open = [review(1, "Clear?", null)];
    const withdraw = { type: "group.withdraw-review", groupId: goal.id, reviewId: id(1) } as const;
    assert.equal(yield* decide(withdraw, agent("b"), open), "review-not-yours");
    assert.equal(yield* decide(withdraw, agent("a"), open), "withdrawn");
  }),
);
