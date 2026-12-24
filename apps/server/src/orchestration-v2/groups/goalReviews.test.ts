import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  GoalReviewId,
  GroupId,
  ProjectId,
  ThreadId,
  type GoalReview,
  type GoalEvidenceReport,
  type GoalReviewAnswer,
  type GoalReviewFile,
  type Group,
  type GroupMembershipActor,
} from "@weave/contracts";
import * as Effect from "effect/Effect";

import { decideReview, type GoalReviewCommand } from "./goalReviews.ts";
import type { PhaseResult } from "./phaseTimeline.ts";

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
  kept: GoalReviewFile[] = [],
  given: Partial<Parameters<typeof decideReview>[0]> = {},
) =>
  decideReview({
    command,
    actor,
    goal,
    leads: false,
    mayReport: true,
    kept,
    results: [],
    reviews,
    ...given,
  }).pipe(
    Effect.map(({ change }) => change.type),
    Effect.catch(({ reason }) => Effect.succeed(reason)),
  );
const offer = (question: string, results: number[] = []): GoalReviewCommand => ({
  type: "group.offer-review",
  groupId: goal.id,
  reviewId: id(9),
  offer: { question, results },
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
    // The review's own rules refuse an outside program too, should it ever get this far.
    const program = { kind: "system", program: "Release bot" } as const;
    assert.equal(yield* decide(answer({ kind: "good" }), program, open), "review-user-only");
    assert.equal(yield* decide(offer("Fast?"), program), "review-agent-only");
    const withdraw = { type: "group.withdraw-review", groupId: goal.id, reviewId: id(1) } as const;
    assert.equal(yield* decide(withdraw, program, open), "review-agent-only");
    const empty = { kind: "off", pins: [{ file: 0, x: 0, y: 0, note: " " }], note: "" } as const;
    assert.equal(yield* decide(answer(empty), { kind: "user" }, open), "review-empty");
    const nowhere = { ...empty, pins: [{ file: 1, x: 0, y: 0, note: "Here" }] };
    assert.equal(yield* decide(answer(nowhere), { kind: "user" }, open), "review-not-found");
  }),
);

it.effect("brings an answered review back only with something new to look at", () =>
  Effect.gen(function* () {
    const past = (kind: "good" | "no_need") => [review(1, "Clear?", { kind })];
    const again = (question: string, files: GoalReviewFile[], reviews = past("no_need")) =>
      decide(offer(question), agent("a"), reviews, files);
    const same = picture("one");
    assert.equal(yield* again("clear? ", [same]), "review-answered");
    assert.equal(yield* again("Clear?", []), "review-answered");
    // What was waved away does not return under another question; an answered picture may.
    assert.equal(yield* again("Is this readable?", [same]), "review-answered");
    assert.equal(yield* again("Is this readable?", [same], past("good")), "offered");
    assert.equal(yield* again("Clear?", [same, picture("two")]), "offered");
  }),
);

it.effect("knows a file by its content, not by its thread, name or place", () =>
  Effect.gen(function* () {
    const past = {
      ...review(1, "Clear?", { kind: "no_need" }),
      offer: {
        ...review(1, "Clear?", null).offer,
        files: [
          { name: "a.png", path: "/a.png", attachmentId: "thread-a-1", digest: "picture" },
          { name: "plan.md", path: "/plan.md", digest: "first draft" },
        ],
      },
    };
    const again = (file: GoalReviewFile) => decide(offer("Clear?"), agent("b"), [past], [file]);
    const other = { name: "b.png", path: "/b.png", attachmentId: "thread-b-1" };
    assert.equal(yield* again({ ...other, digest: "picture" }), "review-answered");
    assert.equal(yield* again({ ...other, digest: "another picture" }), "offered");
    const plan = { name: "plan.md", path: "/plan.md" };
    assert.equal(yield* again({ ...plan, digest: "second draft" }), "offered");
    // Where the content could not be read, the same place counts as the same thing.
    assert.equal(yield* again(plan), "review-answered");
  }),
);

it.effect("takes a result for new only with another outcome or other words", () =>
  Effect.gen(function* () {
    const result = (sequence: number, given: Partial<GoalEvidenceReport>): PhaseResult => ({
      sequence,
      at,
      runId: null,
      startedAt: null,
      thread: null,
      completion: false,
      outdated: false,
      report: { kind: "test", summary: "Ten orders\nDetails", result: "failed", ...given },
    });
    const results = [result(1, {}), result(2, {}), result(3, { result: "passed" })];
    const shown = { sequence: 1, kind: "test", headline: "Ten orders", result: "failed" } as const;
    const past = {
      ...review(1, "Clear?", { kind: "good" }),
      offer: { ...review(1, "Clear?", null).offer, files: [], results: [shown] },
    };
    const again = (sequence: number) =>
      decide(offer("Clear?", [sequence]), agent("a"), [past], [], { results });
    assert.equal(yield* again(1), "review-answered");
    assert.equal(yield* again(2), "review-answered");
    assert.equal(yield* again(3), "offered");
    assert.equal(yield* again(4), "review-result");
  }),
);

it.effect("holds at most ten open reviews, and none on a dropped goal", () =>
  Effect.gen(function* () {
    const open = (count: number) =>
      Array.from({ length: count }, (_, n) => ({
        ...review(1, `Question ${n}?`, null),
        id: GoalReviewId.make(`00000000-0000-4000-8000-0000000002${String(n).padStart(2, "0")}`),
      }));
    const next = offer("Another?");
    assert.equal(yield* decide(next, agent("a"), open(9)), "offered");
    assert.equal(yield* decide(next, agent("a"), open(10)), "review-limit");
    assert.equal(yield* decide(offer("question 3?"), agent("a"), open(9)), "review-open");
    const on = (status: Group["status"]) =>
      decide(next, agent("a"), [], [], { goal: { ...goal, status } });
    assert.equal(yield* on("dropped"), "review-goal-dropped");
    assert.equal(yield* on("done"), "offered");
    assert.equal(
      yield* decide(next, agent("a"), [], [], { mayReport: false }),
      "evidence-not-member",
    );
    assert.equal(yield* decide(next, { kind: "user" }), "review-agent-only");
  }),
);

it.effect("takes no more once a goal had a hundred reviews, withdrawn ones included", () =>
  Effect.gen(function* () {
    const past = (count: number) =>
      Array.from({ length: count }, (_, n) => ({
        ...review(1, `Question ${n}?`, null),
        id: GoalReviewId.make(`00000000-0000-4000-8000-000000001${String(n).padStart(3, "0")}`),
        state: "withdrawn" as const,
      }));
    assert.equal(yield* decide(offer("Another?"), agent("a"), past(99)), "offered");
    assert.equal(yield* decide(offer("Another?"), agent("a"), past(100)), "review-total");
  }),
);

it.effect("lets an agent take back only what it offered itself", () =>
  Effect.gen(function* () {
    const open = [review(1, "Clear?", null)];
    const withdraw = { type: "group.withdraw-review", groupId: goal.id, reviewId: id(1) } as const;
    assert.equal(yield* decide(withdraw, agent("b"), open), "review-not-yours");
    assert.equal(yield* decide(withdraw, agent("a"), open), "withdrawn");
    assert.equal(yield* decide(withdraw, agent("b"), open, [], { leads: true }), "withdrawn");
    assert.equal(yield* decide(withdraw, { kind: "user" }, open), "review-agent-only");
    const closed = [review(1, "Clear?", { kind: "good" })];
    assert.equal(yield* decide(withdraw, agent("a"), closed), "review-closed");
    assert.equal(
      yield* decide(answer({ kind: "good" }), { kind: "user" }, closed),
      "review-closed",
    );
  }),
);
