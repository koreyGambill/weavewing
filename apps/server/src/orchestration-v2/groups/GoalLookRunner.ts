import {
  DEFAULT_MODEL_BY_PROVIDER,
  GoalKeepChecking,
  GroupId,
  ProviderDriverKind,
  type GoalPendingLook,
  type ModelSelection,
  ProjectId,
  type ThreadId,
} from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import { resolveProjectSettings } from "@weave/shared/projectSettings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import packageJson from "../../../package.json" with { type: "json" };
import { ServerConfig } from "../../config.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { NotificationService } from "../../notifications/NotificationService.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { forkParked } from "../../serverActivation.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { EventSinkV2 } from "../EventSink.ts";
import { type ProjectRow, ProjectStoreV2 } from "../ProjectStore.ts";
import * as ThreadManagement from "../ThreadManagementService.ts";
import { goalLookPrompt } from "./goalLookPrompt.ts";
import { goalLookCommandId, goalLookMessageId, goalLookThreadId } from "./goalLookThread.ts";
import { GroupService } from "./GroupService.ts";
import { claimCheckingNews, readOwedCheckingNews } from "./GroupStore.ts";
import { checkingClock, planLook, type CheckingNews } from "./keepChecking.ts";

const CODEX = ProviderDriverKind.make("codex");
/** How often a watched goal is asked whether a look is due. Nothing runs while none is watched. */
const TICK = "1 minute";
/** Time for the agent to end its turn after its look is over. */
const WRAP_UP_MS = 60_000;
/** A look's thread is kept as long as its day is shown. */
const KEEP_THREAD_DAYS = 14;

const decodeWatched = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      goalId: GroupId,
      name: Schema.String,
      purpose: Schema.NullOr(Schema.String),
      projectId: ProjectId,
      watch: Schema.fromJsonString(GoalKeepChecking),
    }),
  ),
);
type Watched = Effect.Success<ReturnType<typeof decodeWatched>>[number];

class GoalLookStartError extends Schema.TaggedError<GoalLookStartError>()("GoalLookStartError", {
  reason: Schema.Literals(["project", "codex", "results"]),
}) {
  override get message(): string {
    switch (this.reason) {
      case "project":
        return "The goal's project no longer exists.";
      case "codex":
        return "Looks at a goal need an enabled Codex provider.";
      case "results":
        return "The results path is missing, or holds the home folder or Weavewing's own data.";
    }
  }
}

const NAME_LIMIT = 70;
/** Fixed words only. What an agent wrote stays on the goal page, where it shows as plain text. */
function checkingPost({ kind, goal }: Pick<CheckingNews, "kind" | "goal">) {
  const name = `“${goal.length > NAME_LIMIT ? `${goal.slice(0, NAME_LIMIT - 1)}…` : goal}”`;
  switch (kind) {
    case "wrong":
      return {
        title: `${name} no longer holds`,
        body: "Two agents looked, and the second could not disprove the first.",
        outcome: "fail" as const,
      };
    case "unsure":
      return {
        title: `Not sure whether ${name} still holds`,
        body: "No daily look could tell for three days.",
        outcome: "warn" as const,
      };
    case "dropped":
    case "deleted":
      return { title: `An agent ${kind} ${name} while it was red`, outcome: "warn" as const };
  }
}

export class GoalLookRunner extends Context.Service<
  GoalLookRunner,
  {
    /** Sweeps for as long as the scope lives, but only while the user keeps a goal checked. */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /**
     * Starts what is due, makes up for what a crash cut short, clears away finished looks and posts
     * news. True while there is a reason to come back in a minute.
     */
    readonly sweep: Effect.Effect<boolean>;
  }
>()("weave/orchestration-v2/groups/GoalLookRunner") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const groups = yield* GroupService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const notifications = yield* NotificationService;
  const providers = yield* ProviderInstanceRegistry;
  const settings = yield* ServerSettingsService;
  const projects = yield* ProjectStoreV2;
  const sink = yield* EventSinkV2;
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeFolder = yield* HostProcess.HomeDirectory;
  const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;

  /** Looks this process has started, so that a restarted one starts them again under the same names. */
  const started = new Set<string>();
  /** When a look whose thread is still open was first seen to be over. */
  const overSince = new Map<string, number>();
  let toldThrough = 0;

  const watched = Effect.gen(function* () {
    return yield* decodeWatched(
      yield* sql`
        SELECT group_id AS "goalId", json_extract(payload_json, '$.name') AS name,
          json_extract(payload_json, '$.purpose') AS purpose,
          json_extract(payload_json, '$.homeProject.projectId') AS "projectId",
          json_extract(payload_json, '$.keepChecking') AS watch
        FROM orchestration_group_projection
        WHERE kind = 'goal' AND json_type(payload_json, '$.keepChecking') IS NOT NULL
          AND json_extract(payload_json, '$.status') = 'done'
          AND json_extract(payload_json, '$.homeProject.environmentId') = ${environmentId}
      `.pipe(NodeSqliteClient.readOnly),
    );
  });

  const holds = (outer: string, inner: string) => {
    const inside = path.relative(outer, inner);
    return !path.isAbsolute(inside) && inside.split(path.sep)[0] !== "..";
  };
  const real = (file: string) => fs.realPath(file).pipe(Effect.option);

  /** The one extra path the user named. It must not open the home folder or any Weavewing data. */
  const resultsPath = Effect.fn("GoalLookRunner.resultsPath")(function* (named: string) {
    const refused = new GoalLookStartError({ reason: "results" });
    const target = yield* real(named);
    if (!path.isAbsolute(named) || Option.isNone(target)) return yield* refused;
    const home = Option.getOrElse(yield* real(homeFolder), () => homeFolder);
    if (holds(target.value, home)) return yield* refused;
    for (const own of [
      config.baseDir,
      config.stateDir,
      path.join(homeFolder, ".weave"),
      path.join(homeFolder, ".t3"),
    ]) {
      const folder = Option.getOrElse(yield* real(own), () => own);
      if (holds(target.value, folder) || holds(folder, target.value)) return yield* refused;
    }
    return target.value;
  });

  /** The server's own trace. The other logs beside it hold what every thread said. */
  const logPaths = Effect.gen(function* () {
    const { dir, base } = path.parse(config.serverTracePath);
    const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed((): string[] => []));
    return names
      .filter((name) => name.startsWith(base) && /^(\.\d+)?$/.test(name.slice(base.length)))
      .toSorted()
      .map((name) => path.join(dir, name));
  });

  const modelFor = Effect.fn("GoalLookRunner.modelFor")(function* (project: ProjectRow) {
    const instances = (yield* providers.listInstances).filter(
      ({ enabled, driverKind }) => enabled && driverKind === CODEX,
    );
    const { defaultModelSelection } = resolveProjectSettings(
      yield* settings.getSettings,
      project.projectId,
      project,
    ).settings;
    if (instances.some(({ instanceId }) => instanceId === defaultModelSelection?.instanceId))
      return defaultModelSelection as ModelSelection;
    const [codex] = instances;
    if (codex === undefined) return yield* new GoalLookStartError({ reason: "codex" });
    return { instanceId: codex.instanceId, model: DEFAULT_MODEL_BY_PROVIDER[CODEX]! };
  });

  /** Every id comes from the look, so a second start finds the first one's receipts. */
  const startLook = Effect.fn("GoalLookRunner.startLook")(function* (
    { goalId, name, purpose, projectId, watch }: Watched,
    look: GoalPendingLook,
  ) {
    const project = yield* projects.get(projectId);
    if (Option.isNone(project)) return yield* new GoalLookStartError({ reason: "project" });
    const modelSelection = yield* modelFor(project.value);
    const results = watch.results === undefined ? null : yield* resultsPath(watch.results);
    const logs = yield* logPaths;
    const threadId = goalLookThreadId(look.id);
    yield* threads.dispatch({
      type: "thread.create",
      commandId: goalLookCommandId(look.id, "create"),
      threadId,
      projectId,
      title: `A look at “${name}”`.slice(0, 200),
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      looksOnly: { readablePaths: [...logs, ...(results === null ? [] : [results])] },
      goalLook: { goalId, lookId: look.id },
      createdBy: "system",
      creationSource: "server",
    });
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: goalLookCommandId(look.id, "start"),
      threadId,
      messageId: goalLookMessageId(look.id),
      text: goalLookPrompt({
        goal: { name, purpose: purpose ?? undefined },
        watch,
        look,
        today: look.day,
        version: packageJson.version,
        projectPath: project.value.workspaceRoot,
        logPaths: logs,
        resultsPath: results,
      }),
      attachments: [],
      modelSelection,
      origin: { kind: "system", event: "look at a finished goal" },
      createdBy: "system",
      creationSource: "server",
      dispatchMode: { type: "start_immediately" },
    });
  });

  const checkGoal = Effect.fn("GoalLookRunner.checkGoal")(function* (goal: Watched) {
    const clock = checkingClock(yield* DateTime.now);
    let { watch } = goal;
    // Asking first keeps a quiet minute from taking the lock that goal changes wait for.
    if (planLook(watch, clock, () => "").kind !== "wait") {
      yield* groups.takeDueLook(goal.goalId);
      const now = yield* groups.goal(goal.goalId);
      if (now?.status !== "done" || now.keepChecking === undefined) return;
      watch = now.keepChecking;
    }
    const look = watch.pending;
    if (look?.startedAt === undefined || started.has(look.id)) return;
    yield* startLook({ ...goal, watch }, look);
    started.add(look.id);
  });

  const lookThreads = sql<{
    readonly threadId: ThreadId;
    readonly lookId: string;
    readonly createdAt: string;
    readonly archived: number;
  }>`
    SELECT thread_id AS "threadId", json_extract(payload_json, '$.lineage.goalLook.lookId') AS "lookId",
      json_extract(payload_json, '$.createdAt') AS "createdAt",
      json_extract(payload_json, '$.archivedAt') IS NOT NULL AS archived
    FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL AND thread_id >= 'goal-look:' AND thread_id < 'goal-look;'
      AND json_type(payload_json, '$.lineage.goalLook') IS NOT NULL
  `.pipe(NodeSqliteClient.readOnly);

  /** Ends and puts away the threads of looks that are over. True while one is still open. */
  const clearAway = Effect.fn("GoalLookRunner.clearAway")(function* (pending: ReadonlySet<string>) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    let isOpen = false;
    for (const { threadId, lookId, createdAt, archived } of yield* lookThreads) {
      if (pending.has(lookId)) {
        isOpen = true;
        continue;
      }
      if (archived === 1) {
        if (now - Date.parse(createdAt) > KEEP_THREAD_DAYS * 86_400_000)
          yield* threads.dispatch({
            type: "thread.delete",
            commandId: goalLookCommandId(lookId, "delete"),
            threadId,
          });
        continue;
      }
      const run = ThreadManagement.latestActiveRun(
        yield* threads.getThreadRecords(threadId, ["runs"]),
      );
      if (run === undefined) {
        overSince.delete(lookId);
        yield* threads.dispatch({
          type: "thread.archive",
          commandId: goalLookCommandId(lookId, "archive"),
          threadId,
        });
        continue;
      }
      isOpen = true;
      const since = overSince.get(lookId) ?? now;
      overSince.set(lookId, since);
      if (now - since >= WRAP_UP_MS)
        yield* threads.dispatch({
          type: "run.interrupt",
          commandId: goalLookCommandId(lookId, `interrupt:${run.id}`),
          threadId,
          runId: run.id,
        });
    }
    return isOpen;
  });

  const postNews = Effect.fn("GoalLookRunner.postNews")(function* () {
    for (const { sequence, goalId, news } of yield* readOwedCheckingNews(sql, toldThrough)) {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* notifications.postEvent({
        kind: "goal-check",
        ...checkingPost(news),
        subject: news.goal,
        threadId: news.threadId,
        groupId: goalId,
        arcId: news.arcId,
        projectId: news.projectId,
        groupIds: [goalId, ...news.above],
        claim: claimCheckingNews(sql, { sequence, goalId }, now),
      });
      toldThrough = sequence;
    }
  });

  /** One goal's trouble must not keep the others from being looked at. */
  const logged = <E, R>(what: string, effect: Effect.Effect<void, E, R>) =>
    effect.pipe(Effect.catchCause((cause) => Effect.logWarning(what, { cause })));

  const sweep: GoalLookRunner["Service"]["sweep"] = Effect.gen(function* () {
    const goals = yield* watched;
    for (const goal of goals) yield* logged("Could not look at a finished goal", checkGoal(goal));
    yield* logged("Could not post news of a finished goal", postNews());
    const pending = new Set((yield* watched).flatMap(({ watch }) => watch.pending?.id ?? []));
    const isOpen = yield* clearAway(pending);
    return isOpen || goals.some(({ watch }) => watch.state !== "paused");
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not check finished goals", { cause }).pipe(Effect.as(true)),
    ),
    Effect.withSpan("GoalLookRunner.sweep"),
  );

  const start: GoalLookRunner["Service"]["start"] = Effect.fn("GoalLookRunner.start")(function* () {
    const wake = yield* Queue.sliding<void>(1);
    const changes = yield* sink.subscribeGroupChanges;
    yield* forkParked(
      PubSub.take(changes).pipe(Effect.andThen(Queue.offer(wake, undefined)), Effect.forever),
    );
    yield* forkParked(
      Effect.gen(function* () {
        const isBusy = yield* sweep;
        const woken = Queue.take(wake);
        yield* isBusy ? Effect.race(woken, Effect.sleep(TICK)) : woken;
      }).pipe(Effect.forever),
    );
  });

  return GoalLookRunner.of({ start, sweep });
});

export const layer = Layer.effect(GoalLookRunner, make);

/** Looks for as long as the server runs. */
export const layerWorker = Layer.effectDiscard(
  Effect.flatMap(GoalLookRunner, (runner) => runner.start()),
).pipe(Layer.provide(layer));
