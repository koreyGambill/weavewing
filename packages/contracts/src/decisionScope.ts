import * as Schema from "effect/Schema";

import { NonNegativeInt, ProjectId } from "./baseSchemas.ts";

/**
 * Where a decision or a thread record entry applies. `label` is the project name when the scope
 * was chosen.
 */
export const DecisionScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("thread") }),
  Schema.Struct({ kind: Schema.Literal("project"), projectId: ProjectId, label: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("everywhere") }),
]);
export type DecisionScope = typeof DecisionScope.Type;

/**
 * The reach the user saw and accepted for a scope wider than the decision's current one. The
 * server refuses the change when the scope reaches a different number of threads by then.
 */
export const DecisionWidening = Schema.Struct({ threadCount: NonNegativeInt });
export type DecisionWidening = typeof DecisionWidening.Type;
