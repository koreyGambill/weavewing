import { GroupError, type GroupId } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { agentHome, groupsElsewhere } from "../../profiles/homes.ts";
import { requireOpenQuestionTarget } from "./GroupStore.ts";

/**
 * Checks the initiative or goal a question is tagged with. Apart from `GroupService` so thread
 * workspaces need only the database to check a tag.
 */
export class QuestionTargets extends Context.Service<
  QuestionTargets,
  {
    /**
     * Succeeds for an open initiative or goal in this environment; fails with `group-not-found`
     * alike for a missing, closed, hidden or other group, so a refusal tells nothing about which.
     */
    readonly require: (groupId: GroupId) => Effect.Effect<void, GroupError>;
  }
>()("weave/orchestration-v2/groups/QuestionTargets") {}

const isGroupError = Schema.is(GroupError);

export const layer = Layer.effect(
  QuestionTargets,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return QuestionTargets.of({
      require: Effect.fn("QuestionTargets.require")(
        function* (groupId: GroupId) {
          const caller = yield* agentHome(sql);
          if (
            caller !== undefined &&
            (yield* groupsElsewhere(sql, caller.homeProfileId)).has(groupId)
          )
            return yield* new GroupError({ reason: "group-not-found" });
          yield* requireOpenQuestionTarget(sql, groupId);
        },
        Effect.mapError((cause) =>
          isGroupError(cause) ? cause : new GroupError({ reason: "storage", cause }),
        ),
      ),
    });
  }),
);
