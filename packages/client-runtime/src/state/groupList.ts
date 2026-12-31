import {
  type EnvironmentId,
  Group,
  GroupMembership,
  GroupProjection,
  WS_METHODS,
} from "@weave/contracts";
import { applyGroupItem } from "@weave/shared/groupChanges";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { isAuthorizationFailure, subscribeDynamicWithSession } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import { runCachePersistence } from "./cachePersistence.ts";
import { persistQuery } from "./queryPersistence.ts";
import { canResumeOnBuild, serverBuild, type ServerBuild } from "./resumeOrigin.ts";

const SAVED_KEY = "groups";
const savedGroups = persistQuery(
  Schema.Struct({
    origin: Schema.Struct({
      serverVersion: Schema.String,
      databaseMigration: Schema.NullOr(Schema.Int),
      snapshotAt: Schema.Number,
    }),
    projection: GroupProjection,
  }),
);
const { id, name, parentId, homeProject, homeProfileId, kind, order, status, leadThread } =
  Group.fields;
const { statusChangedAt, statusReason, waitsForGoalId, reportedAt } = Group.fields;
const { createdAt, updatedAt } = Group.fields;
/** What a list draws of folders, arcs and their goals. Notes and the rest stay unread. */
const savedOutline = persistQuery(
  Schema.Struct({
    projection: Schema.Struct({
      sequence: GroupProjection.fields.sequence,
      groups: Schema.Array(
        Schema.Struct({
          id,
          name,
          parentId,
          homeProject,
          homeProfileId,
          kind,
          order,
          status,
          leadThread,
          statusChangedAt,
          statusReason,
          waitsForGoalId,
          reportedAt,
          createdAt,
          updatedAt,
        }),
      ),
      memberships: Schema.Array(GroupMembership),
    }),
  }),
);

/**
 * The folders and arcs of an earlier run, with how far their goals are but no notes, for a list that
 * is drawn before the server answers. Null when there are none. A goal that asked for the user then
 * may have its answer by now, so it asks for nothing.
 */
export const loadSavedGroupOutline = Effect.fn("loadSavedGroupOutline")(function* (
  environmentId: EnvironmentId,
) {
  const saved = Option.getOrNull(yield* savedOutline.load(environmentId, SAVED_KEY));
  if (saved === null) return null;
  const { sequence, groups, memberships } = saved.projection;
  if (groups.every((group) => group.kind === "goal")) return null;
  return {
    sequence,
    groups: groups.map((group) => ({
      ...group,
      status: group.status === "needs_you" ? "active" : group.status,
      notes: "",
      notesEditedAt: null,
      briefRef: null,
      trackerLinks: [],
    })),
    memberships,
  } satisfies GroupProjection;
});

type Held = {
  readonly origin: (ServerBuild & { readonly snapshotAt: number }) | null;
  readonly projection: GroupProjection;
};

const NO_GROUPS: GroupProjection = { sequence: 0, groups: [], memberships: [] };

/**
 * An environment's arcs and goals. The server sends a full list only when what this client holds
 * cannot be continued. The copy from an earlier run is given out only once the server has confirmed
 * it; until then a list can draw its outline, `loadSavedGroupOutline`.
 */
export const groupList = Stream.unwrap(
  Effect.gen(function* () {
    const { environmentId } = (yield* EnvironmentSupervisor.EnvironmentSupervisor).target;
    const saved = yield* savedGroups.load(environmentId, SAVED_KEY);
    let held: Held | null = Option.getOrNull(saved);
    let asked: { readonly session: RpcSession; readonly build: ServerBuild | null } | null = null;
    const reloads = yield* Queue.unbounded<void>();
    const saves = yield* Queue.sliding<void>(1);
    const save = Effect.suspend(() =>
      held === null || held.origin === null
        ? Effect.void
        : savedGroups.save(environmentId, SAVED_KEY, { ...held, origin: held.origin }),
    );
    yield* runCachePersistence(saves, () => save).pipe(Effect.forkScoped);

    return subscribeDynamicWithSession(
      WS_METHODS.groupsSubscribe,
      Effect.fnUntraced(function* (session) {
        const build = yield* session.initialConfig.pipe(
          Effect.map(({ environment }) => serverBuild(environment)),
          Effect.orElseSucceed(() => null),
        );
        const now = yield* Clock.currentTimeMillis;
        if (held?.origin == null || build === null || !canResumeOnBuild(held.origin, build, now)) {
          held = null;
        }
        asked = { session, build };
        return {
          changes: true as const,
          ...(held === null
            ? {}
            : {
                afterSequence: held.projection.sequence,
                ...(held.projection.goalPlans ? { goalPlans: true as const } : {}),
              }),
        };
      }),
      { resubscribe: Stream.fromQueue(reloads) },
    ).pipe(
      Stream.mapEffect(([session, item]) =>
        Effect.gen(function* () {
          // One that was still on its way when the connection changed.
          if (asked?.session !== session) return null;
          const projection = applyGroupItem(held?.projection ?? null, item);
          if (projection === null) {
            held = null;
            yield* Queue.offer(reloads, undefined);
            return null;
          }
          const origin: Held["origin"] =
            item.kind === "changes"
              ? (held?.origin ?? null)
              : asked.build && { ...asked.build, snapshotAt: yield* Clock.currentTimeMillis };
          // Nothing happened while it was away, so what is saved is still right.
          const unchanged = projection === held?.projection;
          held = { origin, projection };
          if (!unchanged) yield* Queue.offer(saves, undefined);
          return projection;
        }),
      ),
      Stream.filter((projection) => projection !== null),
      // Hides the list. What is saved goes with everything else saved for the server.
      Stream.catchCause((cause) =>
        isAuthorizationFailure(cause)
          ? Stream.concat(Stream.make(NO_GROUPS), Stream.failCause(cause))
          : Stream.failCause(cause),
      ),
    );
  }),
);
