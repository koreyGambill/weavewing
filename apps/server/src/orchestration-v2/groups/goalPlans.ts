import type { GoalPlannedPhase, Group } from "@weave/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { ServerSettingsService } from "../../serverSettings.ts";
import { readPhaseResults } from "./GroupStore.ts";
import { stillPlanned } from "./phaseTimeline.ts";

/** Whether the Planned phases beta is on. Settings that cannot be read turn nothing on. */
export const makePlansOn = Effect.map(ServerSettingsService, (settings) =>
  settings.settingsOfCaller.pipe(
    Effect.map(({ goalPlansEnabled }) => goalPlansEnabled),
    Effect.orElseSucceed(() => false),
  ),
);

/**
 * A goal's planned phases without a result, wherever those were recorded: a goal that moved to
 * another arc has not lost the work it did before.
 */
export const readPlanned = Effect.fn("goalPlans.readPlanned")(function* (
  sql: SqlClient.SqlClient,
  { id, plan }: Pick<Group, "id" | "plan">,
) {
  return plan === undefined
    ? ([] satisfies GoalPlannedPhase[])
    : stillPlanned(plan, yield* readPhaseResults(sql, null, id));
});
