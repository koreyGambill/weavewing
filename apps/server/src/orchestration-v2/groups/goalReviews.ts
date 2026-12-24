import {
  GoalReview,
  GoalReviewAnswer,
  GoalReviewId,
  GoalReviewOffer,
  GroupError,
  GroupHistoryActor,
  GroupId,
  IsoDateTime,
  MAX_GOAL_REVIEWS,
  NonNegativeInt,
  MAX_OPEN_GOAL_REVIEWS,
  type GoalReviewFile,
  type Group,
  type GroupCommand,
  type GroupMembershipActor,
  type ScopedThreadRef,
} from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type { PhaseResult } from "./phaseTimeline.ts";

const SeenFile = Schema.Struct({
  file: NonNegativeInt,
  /** Null when it was gone or could not be read. */
  digest: Schema.NullOr(Schema.String),
});
export type SeenFile = typeof SeenFile.Type;

/** One step of a review, kept in the goal's event history. */
export const GoalReviewEntry = Schema.Struct({
  goalId: GroupId,
  reviewId: GoalReviewId,
  change: Schema.Union([
    Schema.Struct({ type: Schema.Literal("offered"), offer: GoalReviewOffer }),
    Schema.Struct({ type: Schema.Literal("withdrawn") }),
    Schema.Struct({
      type: Schema.Literal("answered"),
      answer: GoalReviewAnswer,
      /** What the offer's files held when the user answered, for those that can change. */
      seen: Schema.optionalKey(Schema.Array(SeenFile)),
    }),
  ]),
});
export type GoalReviewEntry = typeof GoalReviewEntry.Type;

/** Apart from every other group event, so a goal's reviews are found without reading those. */
export const GOAL_REVIEW_EVENT = "goal.review";

export type GoalReviewCommand = Extract<
  GroupCommand,
  { type: "group.offer-review" | "group.withdraw-review" | "group.answer-review" }
>;
export const isReviewCommand = (command: GroupCommand): command is GoalReviewCommand =>
  command.type === "group.offer-review" ||
  command.type === "group.withdraw-review" ||
  command.type === "group.answer-review";

const decodeEntries = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      at: IsoDateTime,
      actor: Schema.fromJsonString(GroupHistoryActor),
      entry: Schema.fromJsonString(GoalReviewEntry),
      title: Schema.NullOr(Schema.String),
      glyphSeed: Schema.NullOr(Schema.Number),
      subagent: Schema.BooleanFromBit,
    }),
  ),
);

/** Every review a goal was ever offered, the newest first. */
export const readGoalReviews = Effect.fn("goalReviews.read")(function* (
  sql: SqlClient.SqlClient,
  goalId: GroupId,
) {
  const rows = yield* decodeEntries(
    yield* sql`
      SELECT event.occurred_at AS "at", event.actor_json AS actor,
        json_extract(event.payload_json, '$.review') AS entry, thread.title,
        json_extract(thread.payload_json, '$.glyphSeed') AS "glyphSeed",
        json_extract(thread.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
          OR json_extract(thread.payload_json, '$.delegatedFrom') IS NOT NULL AS subagent
      FROM orchestration_group_events AS event
      LEFT JOIN orchestration_v2_projection_threads AS thread
        ON thread.thread_id = json_extract(event.actor_json, '$.threadId')
      WHERE event.event_type = ${GOAL_REVIEW_EVENT}
        AND json_extract(event.payload_json, '$.review.goalId') = ${goalId}
      ORDER BY event.sequence
    `.pipe(NodeSqliteClient.readOnly),
  );
  const reviews = new Map<GoalReviewId, GoalReview>();
  for (const { at, actor, entry, title, glyphSeed, subagent } of rows) {
    const { reviewId, change } = entry;
    if (change.type === "offered") {
      if (actor.kind !== "thread") continue;
      reviews.set(reviewId, {
        id: reviewId,
        offeredAt: at,
        offeredBy: {
          thread: { environmentId: actor.environmentId, threadId: actor.threadId },
          title: title ?? "A deleted thread",
          glyphSeed,
          subagent,
        },
        offer: change.offer,
        state: "open",
        closedAt: null,
        answer: null,
      });
      continue;
    }
    const review = reviews.get(reviewId);
    if (review?.state !== "open") continue;
    reviews.set(reviewId, {
      ...review,
      state: change.type,
      closedAt: at,
      answer: change.type === "answered" ? change.answer : null,
    });
  }
  return [...reviews.values()].toReversed();
});

const sameWords = (text: string) => text.trim().replaceAll(/\s+/g, " ").toLowerCase();
const refuse = (reason: GroupError["reason"]) => new GroupError({ reason });

/**
 * Whether two files are the same thing to look at. Their content decides, whoever offers it and
 * whatever it is called; where either could not be read, only the place it lies in can.
 */
const isSameFile = (a: GoalReviewFile, b: GoalReviewFile) =>
  a.digest !== undefined && b.digest !== undefined
    ? a.digest === b.digest
    : (a.path !== undefined && a.path === b.path) ||
      (a.attachmentId !== undefined && a.attachmentId === b.attachmentId) ||
      (a.artifactId !== undefined &&
        a.artifactId === b.artifactId &&
        // Threads name their artifacts themselves, so two may use the same id.
        a.thread?.threadId === b.thread?.threadId);

type ShownResult = GoalReviewOffer["results"][number];
/** A result told again in the same words is nothing new; another outcome is. */
const isSameResult = (a: ShownResult, b: ShownResult) =>
  a.sequence === b.sequence ||
  (a.kind === b.kind && a.result === b.result && sameWords(a.headline) === sameWords(b.headline));

/** One question, because the user answers with one press. */
function isOneQuestion(text: string) {
  return text.endsWith("?") && text.indexOf("?") === text.length - 1;
}

/**
 * Whether the user has already answered this. The same question comes back only with something new
 * to look at, and what they waved away does not return under another question.
 */
function alreadyAnswered(offer: GoalReviewOffer, reviews: readonly GoalReview[]) {
  const showsSomething = offer.files.length + offer.results.length > 0;
  return reviews.some(({ state, answer, offer: past }) => {
    if (state !== "answered") return false;
    const isKnown =
      offer.files.every((file) => past.files.some((seen) => isSameFile(file, seen))) &&
      offer.results.every((result) => past.results.some((seen) => isSameResult(result, seen)));
    if (!isKnown) return false;
    return (
      sameWords(past.question) === sameWords(offer.question) ||
      (answer?.kind === "no_need" && showsSomething)
    );
  });
}

/** Turns the results an offer names into what the user sees of them, with their files. */
const resolveOffer = Effect.fn("goalReviews.resolveOffer")(function* (
  command: Extract<GoalReviewCommand, { type: "group.offer-review" }>,
  kept: ReadonlyArray<GoalReviewFile> | undefined,
  results: readonly PhaseResult[],
  offeredBy: ScopedThreadRef,
) {
  const question = command.offer.question.trim();
  if (!isOneQuestion(question)) return yield* refuse("review-question");
  const named = yield* Effect.forEach(command.offer.results ?? [], (sequence) => {
    const result = results.find((candidate) => candidate.sequence === sequence);
    return result === undefined ? refuse("review-result") : Effect.succeed(result);
  });
  const { why, proven = [], unproven = [] } = command.offer;
  const all: ReadonlyArray<GoalReviewFile> = kept ?? [
    ...(command.offer.files ?? []).map((file) => ({ ...file, thread: offeredBy })),
    ...named.flatMap(({ report, thread }) =>
      (report.files ?? []).map((file) => (thread === null ? file : { ...file, thread })),
    ),
  ];
  const files = all.filter(
    (file, index) => !all.slice(0, index).some((earlier) => isSameFile(file, earlier)),
  );
  return {
    question,
    ...(why === undefined ? {} : { why }),
    files: files.slice(0, 12),
    results: named.map(({ sequence, report }) => ({
      sequence,
      kind: report.kind,
      headline: (report.subject ?? report.summary.split("\n")[0]!).trim().slice(0, 200),
      ...(report.result === undefined ? {} : { result: report.result }),
    })),
    proven,
    unproven,
  } satisfies GoalReviewOffer;
});

/**
 * Decides one step of a review. An agent offers and takes back its own offers; only the user
 * answers. `mayReport` is whether the actor works on the goal or leads its arc.
 */
export const decideReview = Effect.fn("goalReviews.decide")(function* (input: {
  readonly command: GoalReviewCommand;
  readonly actor: GroupMembershipActor;
  readonly goal: Group;
  readonly leads: boolean;
  readonly mayReport: boolean;
  /** The offer's files with their copies and digests, once the server has taken them. */
  readonly kept?: ReadonlyArray<GoalReviewFile> | undefined;
  /** The files' content is not read yet, so whether they are new cannot be decided. */
  readonly unread?: boolean;
  readonly results: readonly PhaseResult[];
  readonly reviews: readonly GoalReview[];
}) {
  const { command, actor, goal, reviews } = input;
  const { groupId: goalId, reviewId } = command;
  const review = reviews.find(({ id }) => id === reviewId);
  if (command.type === "group.answer-review") {
    if (actor.kind !== "user") return yield* refuse("review-user-only");
    if (review === undefined) return yield* refuse("review-not-found");
    if (review.state !== "open") return yield* refuse("review-closed");
    const { answer } = command;
    if (answer.kind === "off") {
      const wrote = answer.note.trim() !== "" || answer.pins.some(({ note }) => note.trim() !== "");
      if (!wrote) return yield* refuse("review-empty");
      if (answer.pins.some(({ file }) => file >= review.offer.files.length))
        return yield* refuse("review-not-found");
    }
    return { goalId, reviewId, change: { type: "answered" as const, answer } };
  }
  if (actor.kind !== "thread") return yield* refuse("review-agent-only");
  if (command.type === "group.withdraw-review") {
    if (review === undefined) return yield* refuse("review-not-found");
    const { thread } = review.offeredBy;
    const own = thread.threadId === actor.threadId && thread.environmentId === actor.environmentId;
    if (!own && !input.leads) return yield* refuse("review-not-yours");
    if (review.state !== "open") return yield* refuse("review-closed");
    return { goalId, reviewId, change: { type: "withdrawn" as const } };
  }
  if (!input.mayReport) return yield* refuse("evidence-not-member");
  if (goal.status === "dropped") return yield* refuse("review-goal-dropped");
  if (review !== undefined) return yield* refuse("review-closed");
  if (reviews.length >= MAX_GOAL_REVIEWS) return yield* refuse("review-total");
  const { threadId, environmentId } = actor;
  const offer = yield* resolveOffer(command, input.kept, input.results, {
    threadId,
    environmentId,
  });
  const open = reviews.filter(({ state }) => state === "open");
  if (open.some((other) => sameWords(other.offer.question) === sameWords(offer.question)))
    return yield* refuse("review-open");
  if (open.length >= MAX_OPEN_GOAL_REVIEWS) return yield* refuse("review-limit");
  if (!input.unread && alreadyAnswered(offer, reviews)) return yield* refuse("review-answered");
  return { goalId, reviewId, change: { type: "offered" as const, offer } };
});

/**
 * What the goal itself says of its reviews after a step: only the open ones, by their question. It
 * comes from the history, because a server from before reviews drops it when it edits the goal.
 */
export function openReviewsAfter(
  reviews: readonly GoalReview[],
  { reviewId, change }: GoalReviewEntry,
  now: string,
) {
  const others = reviews.flatMap(({ id, state, offer, offeredAt }) =>
    state === "open" && id !== reviewId ? [{ id, question: offer.question, offeredAt }] : [],
  );
  return [
    ...others.toReversed(),
    ...(change.type === "offered"
      ? [{ id: reviewId, question: change.offer.question, offeredAt: now }]
      : []),
  ];
}
