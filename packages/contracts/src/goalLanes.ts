import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, ThreadId } from "./baseSchemas.ts";
import { GoalEvidenceReport, GoalPlannedPhase, GroupId } from "./groups.ts";

/** How far a goal's work is, in the order work moves. Nobody sets one: it follows from its phases. */
export const GoalLane = Schema.Literals(["design", "build", "review", "landed", "live", "done"]);
export type GoalLane = typeof GoalLane.Type;

export const GoalLaneState = Schema.Struct({
  goalId: GroupId,
  /** In the order work moves; more than one while several are under way, none when unknown. */
  lanes: Schema.Array(GoalLane),
  /** The last thing known about its work, whichever lane it is in. */
  last: Schema.NullOr(
    Schema.Struct({
      kind: GoalEvidenceReport.fields.kind,
      result: GoalEvidenceReport.fields.result,
      at: IsoDateTime,
      /** False for a turn that ended without saying what came of it. */
      reported: Schema.Boolean,
    }),
  ),
  /** Findings of its reviews and tests that nobody has fixed or left out. */
  unfixed: NonNegativeInt,
  /** What is planned and has no result yet, in order. It never moves the goal's lane. */
  planned: Schema.optionalKey(Schema.Array(GoalPlannedPhase)),
  /** Threads with a turn under way, and what each is there for where that is known. */
  running: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      kind: Schema.NullOr(GoalEvidenceReport.fields.kind),
    }),
  ),
  /** When the user stopped its helpers, while nobody went on since. Absent from older servers. */
  stoppedAt: Schema.optionalKey(IsoDateTime),
  /** The threads of this computer that work or worked on it, themselves or through helpers. */
  roots: Schema.Array(ThreadId),
});
export type GoalLaneState = typeof GoalLaneState.Type;

/** Every goal's lane in one answer, without what its phases hold. Dropped goals are left out. */
export const GoalLanes = Schema.Struct({ goals: Schema.Array(GoalLaneState) });
export type GoalLanes = typeof GoalLanes.Type;
