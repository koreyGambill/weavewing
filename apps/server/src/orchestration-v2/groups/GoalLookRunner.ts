import {
  type ProfileId,
  DEFAULT_MODEL,
  GoalKeepChecking,
  GroupId,
  ProviderDriverKind,
  type GoalPendingLook,
  ProjectId,
  type ThreadId,
} from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import { failureLine } from "@weave/shared/unexplainedFailure";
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
import { ProjectStoreV2 } from "../ProjectStore.ts";
import * as ThreadManagement from "../ThreadManagementService.ts";
import { opensWeaveData } from "../weaveDataFolders.ts";
import { goalLookPrompt } from "./goalLookPrompt.ts";
import { goalLookCommandId, goalLookMessageId, goalLookThreadId } from "./goalLookThread.ts";
import { groupHome } from "../../profiles/homes.ts";
import { GroupService } from "./GroupService.ts";
import { claimCheckingNews, readOwedCheckingNews } from "./GroupStore.ts";
import { whileUnmoved } from "../../profiles/moves.ts";
import { checkingClock, plainLine, planLook, type CheckingNews } from "./keepChecking.ts";
import { actingFor, theServer } from "../../profiles/callerHome.ts";

const CODEX = ProviderDriverKind.make("codex");
/** How often a watched goal is asked whether a look is due. Nothing runs while none is watched. */
const TICK_MS = 60_000;
const DAY_MS = 86_400_000;
/** Time for the agent to end its turn after its look is over. */
const WRAP_UP_MS = 60_000;
/** A look's thread is kept as long as its day is shown. */
const KEEP_THREAD_DAYS = 14;

const decodeWatched = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      goalId: GroupId,
      projectId: ProjectId,
      watch: Schema.fromJsonString(GoalKeepChecking),
    }),
  ),
);
type Watched = Effect.Success<ReturnType<typeof decodeWatched>>[number];

class GoalLookStartError extends Schema.TaggedError<GoalLookStartError>()("GoalLookStartError", {
  reason: Schema.Literals(["project", "folder", "codex", "results", "failed", "completed"]),
  /** What the provider reported, when it did. */
  detail: Schema.optionalKey(Schema.String),
}) {
  override get message(): string {
    switch (this.reason) {
      case "project":
        return "No agent looked, because the goal's project no longer exists.";
      case "failed":
        return this.detail === undefined
          ? "The agent stopped before it had an answer."
          : `The agent stopped before it had an answer: ${this.detail}`;
      case "completed":
        return "The agent ended without an answer.";
      case "folder":
        return "The project has another folder than when you started this check, so this look does not count. Start the check again to look there.";
      case "codex":
        return "No agent looked, because Codex is turned off. Turn it on in Settings, then check again.";
      case "results":
        return "No agent looked, because the results folder is missing, leads elsewhere than before, or holds the home folder or Weavewing's own data.";
    }
  }
}

/** The longest sentence an answer takes. */
const SENTENCE_LIMIT = 280;
const NAME_LIMIT = 70;
/** Fixed words only. What an agent wrote stays on the goal page, where it shows as plain text. */
function checkingPost({ kind, goal, wasRed }: Pick<CheckingNews, "kind" | "goal" | "wasRed">) {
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
        outcome: "none" as const,
      };
    case "reopened":
      return {
        title: `An agent reopened ${name} before a doubt was checked`,
        body: "One look raised a doubt. The second one waits until the goal is finished again.",
        outcome: "none" as const,
      };
    case "dropped":
    case "deleted":
      return wasRed
        ? { title: `An agent ${kind} ${name} while it was red`, outcome: "warn" as const }
        : {
            title: `An agent ${kind} ${name}, so nobody checks it any more`,
            outcome: "none" as const,
          };
  }
}

export class GoalLookRunner extends Context.Service<
  GoalLookRunner,
  {
    /** Sweeps for as long as the scope lives, but only while the user keeps a goal checked. */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /**
     * Starts what is due, makes up for what a crash cut short, clears away finished looks and posts
     * news. Gives the time until there is more to do, or null when only a change of a goal can bring
     * more.
     */
    readonly sweep: Effect.Effect<number | null>;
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
  const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;

  /** Looks this process has started, so that a restarted one starts them again under the same names. */
  const started = new Set<string>();
  /** When a look whose thread is still open was first seen to be over. */
  const overSince = new Map<string, number>();
  let toldThrough = 0;

  const watched = Effect.gen(function* () {
    return yield* decodeWatched(
      yield* sql`
        SELECT group_id AS "goalId",
          json_extract(payload_json, '$.homeProject.projectId') AS "projectId",
          json_extract(payload_json, '$.keepChecking') AS watch
        FROM orchestration_group_projection
        WHERE kind = 'goal' AND json_type(payload_json, '$.keepChecking') IS NOT NULL
          AND json_extract(payload_json, '$.status') = 'done'
          AND json_extract(payload_json, '$.homeProject.environmentId') = ${environmentId}
      `.pipe(NodeSqliteClient.readOnly),
    );
  });

  /** The one extra path the user named, as long as it leads where it led then. */
  const resultsPath = Effect.fn("GoalLookRunner.resultsPath")(
    function* ({ results, resultsTarget }: GoalKeepChecking) {
      if (results === undefined) return null;
      const target = yield* fs.realPath(results).pipe(Effect.orElseSucceed(() => undefined));
      if (
        target === undefined ||
        target !== resultsTarget ||
        (yield* opensWeaveData(target, config))
      )
        return yield* new GoalLookStartError({ reason: "results" });
      return target;
    },
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
  );

  /** The server's own trace. The other logs beside it hold what every thread said. */
  const logPaths = Effect.gen(function* () {
    const { dir, base } = path.parse(config.serverTracePath);
    const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed((): string[] => []));
    return names
      .filter((name) => name.startsWith(base) && /^(\.\d+)?$/.test(name.slice(base.length)))
      .toSorted()
      .map((name) => path.join(dir, name));
  });

  /**
   * The server's Codex model for new threads. The project's own choice does not count: agents can
   * change it, and a small model says "fine" too easily.
   */
  const lookModel = Effect.fn("GoalLookRunner.lookModel")(function* (
    homeProfileId: ProfileId | undefined,
  ) {
    const instances = yield* Effect.filter(yield* providers.listInstances, (instance) =>
      instance.enabled && instance.driverKind === CODEX
        ? settings
            .signInRefusal({ homeProfileId }, instance.instanceId)
            .pipe(Effect.map((refusal) => refusal === null))
        : Effect.succeed(false),
    );
    const { defaultModelSelection: chosen } = yield* settings.settingsOfHome({
      homeProfileId,
    });
    if (chosen !== null && instances.some(({ instanceId }) => instanceId === chosen.instanceId))
      return chosen;
    const [codex] = instances;
    if (codex === undefined) return yield* new GoalLookStartError({ reason: "codex" });
    const { models } = yield* codex.snapshot.getSnapshot;
    const listed = models.find(({ isDefault }) => isDefault);
    return { instanceId: codex.instanceId, model: listed?.slug ?? DEFAULT_MODEL };
  });

  /** The project's folder, as long as it is the one the user meant. */
  const projectFolder = Effect.fn("GoalLookRunner.projectFolder")(function* (
    projectId: ProjectId,
    { projectPath }: GoalKeepChecking,
  ) {
    const project = yield* projects.get(projectId);
    if (Option.isNone(project)) return yield* new GoalLookStartError({ reason: "project" });
    const { workspaceRoot } = project.value;
    if (projectPath !== undefined && projectPath !== workspaceRoot)
      return yield* new GoalLookStartError({ reason: "folder" });
    return workspaceRoot;
  });

  /** Fails once a started look can bring no answer any more. */
  const checkStarted = Effect.fn("GoalLookRunner.checkStarted")(function* (
    { projectId, watch }: Watched,
    look: GoalPendingLook,
  ) {
    yield* projectFolder(projectId, watch);
    const { runs, turnItems } = yield* threads.getThreadRecords(
      goalLookThreadId(look.id),
      ["runs", "turnItems"],
      { turnItemTypes: ["error"] },
    );
    // An interrupted run can go on after a restart, so only these two are the end.
    const status = runs.at(-1)?.status;
    if (status === "completed") return yield* new GoalLookStartError({ reason: status });
    if (status !== "failed") return;
    const detail = turnItems.flatMap((item) =>
      item.type === "error" ? [plainLine(failureLine(item))] : [],
    );
    return yield* new GoalLookStartError({
      reason: status,
      ...(detail.length === 0 ? {} : { detail: detail.at(-1)! }),
    });
  });

  /** Every id comes from the look, so a second start finds the first one's receipts. */
  const startLookAt = Effect.fn("GoalLookRunner.startLook")(function* (
    begunAt: number,
    { goalId, projectId, watch }: Watched,
    look: GoalPendingLook,
  ) {
    const projectPath = yield* projectFolder(projectId, watch);
    const homeProfileId = yield* groupHome(sql, goalId);
    const modelSelection = yield* lookModel(homeProfileId);
    const results = yield* resultsPath(watch);
    const logs = yield* logPaths;
    const threadId = goalLookThreadId(look.id);
    yield* threads.dispatch({
      type: "thread.create",
      commandId: goalLookCommandId(look.id, "create"),
      threadId,
      projectId,
      ...(homeProfileId === undefined ? {} : { homeProfileId }),
      title: `A look at “${watch.goalName ?? watch.promise}”`.slice(0, 200),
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
        watch,
        look,
        today: look.day,
        version: packageJson.version,
        projectPath,
        logPaths: logs,
        resultsPath: results,
      }),
      attachments: [],
      modelSelection,
      origin: { kind: "system", event: "look at a finished goal" },
      createdBy: "system",
      creationSource: "server",
      dispatchMode: { type: "start_immediately" },
      // The goal can have moved since its look got a thread, which then may not read it.
      wordsOf: { by: "goal look", homeProfileId, begunAt },
    });
  });
  const startLook = (goal: Watched, look: GoalPendingLook) =>
    whileUnmoved(sql)((begunAt) => startLookAt(begunAt, goal, look));

  const checkGoal = Effect.fn("GoalLookRunner.checkGoal")(function* (
    goal: Watched,
    pending: Set<string>,
  ) {
    const clock = checkingClock(yield* DateTime.now);
    let { watch } = goal;
    if (watch.pending !== undefined) pending.add(watch.pending.id);
    // Asking first keeps a quiet minute from taking the lock that goal changes wait for.
    if (planLook(watch, clock, () => "").kind !== "wait") {
      yield* groups.takeDueLook(goal.goalId);
      const now = yield* groups.goal(goal.goalId);
      if (now?.status !== "done" || now.keepChecking === undefined) return;
      watch = now.keepChecking;
    }
    const look = watch.pending;
    if (look !== undefined) pending.add(look.id);
    if (look?.startedAt === undefined) return;
    const step = started.has(look.id) ? checkStarted : startLook;
    yield* step({ ...goal, watch }, look).pipe(
      Effect.catchTags({
        GoalLookStartError: ({ message }) =>
          groups.answerLook(goal.goalId, {
            lookId: look.id,
            verdict: "unsure",
            sentence: message.slice(0, SENTENCE_LIMIT).trim(),
            evidence: [],
          }),
      }),
    );
    started.add(look.id);
  });

  const lookThreads = sql<{
    readonly threadId: ThreadId;
    readonly lookId: string;
    readonly createdAt: string;
    readonly archived: number;
    readonly answered: number;
  }>`
    SELECT thread_id AS "threadId", json_extract(payload_json, '$.lineage.goalLook.lookId') AS "lookId",
      json_extract(payload_json, '$.createdAt') AS "createdAt",
      json_extract(payload_json, '$.archivedAt') IS NOT NULL AS archived,
      EXISTS (
        SELECT 1 FROM orchestration_group_projection AS goal,
          json_each(goal.payload_json, '$.keepChecking.answers') AS answer
        WHERE goal.group_id = json_extract(thread.payload_json, '$.lineage.goalLook.goalId')
          AND json_extract(answer.value, '$.lookId')
            = json_extract(thread.payload_json, '$.lineage.goalLook.lookId')
      ) AS answered
    FROM orchestration_v2_projection_threads AS thread
    WHERE deleted_at IS NULL AND thread_id >= 'goal-look:' AND thread_id < 'goal-look;'
      AND json_type(payload_json, '$.lineage.goalLook') IS NOT NULL
  `.pipe(NodeSqliteClient.readOnly);

  /** Ends and puts away the threads of looks that are over. Gives the time until it has more to do. */
  const clearAway = Effect.fn("GoalLookRunner.clearAway")(function* (pending: ReadonlySet<string>) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    let next: number | null = null;
    for (const { threadId, lookId, createdAt, archived, answered } of yield* lookThreads) {
      if (pending.has(lookId)) {
        next = TICK_MS;
        continue;
      }
      if (archived === 1) {
        const left = Date.parse(createdAt) + KEEP_THREAD_DAYS * DAY_MS - now;
        // A day at most, because the clock can be set while this sleeps.
        if (left > 0) next = Math.min(next ?? DAY_MS, left);
        else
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
        next = TICK_MS;
        continue;
      }
      next = TICK_MS;
      const since = overSince.get(lookId) ?? now;
      overSince.set(lookId, since);
      // Without an answer the check itself ended, and its agent ends with it.
      if (answered === 0 || now - since >= WRAP_UP_MS)
        yield* threads.dispatch({
          type: "run.interrupt",
          commandId: goalLookCommandId(lookId, `interrupt:${run.id}`),
          threadId,
          runId: run.id,
          reason: "This look took too long.",
        });
    }
    return next;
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
    effect.pipe(
      Effect.as(true),
      Effect.catchCause((cause) => Effect.logWarning(what, { cause }).pipe(Effect.as(false))),
    );

  const sweep: GoalLookRunner["Service"]["sweep"] = Effect.gen(function* () {
    const goals = yield* watched;
    // The looks that were waited for at any time in this sweep. Their threads stay.
    const pending = new Set<string>();
    for (const goal of goals)
      yield* logged("Could not look at a finished goal", checkGoal(goal, pending));
    const isTold = yield* logged("Could not post news of a finished goal", postNews());
    const next = yield* clearAway(pending);
    return isTold && goals.every(({ watch }) => watch.state === "paused") ? next : TICK_MS;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not check finished goals", { cause }).pipe(Effect.as(TICK_MS)),
    ),
    Effect.withSpan("GoalLookRunner.sweep"),
    actingFor(theServer("starts the looks at the finished goals of every profile")),
  );

  const start: GoalLookRunner["Service"]["start"] = Effect.fn("GoalLookRunner.start")(function* () {
    const wake = yield* Queue.sliding<void>(1);
    const changes = yield* sink.subscribeGroupChanges;
    yield* forkParked(
      PubSub.take(changes).pipe(Effect.andThen(Queue.offer(wake, undefined)), Effect.forever),
    );
    yield* forkParked(
      Effect.gen(function* () {
        const next = yield* sweep;
        const woken = Queue.take(wake);
        yield* next === null ? woken : Effect.race(woken, Effect.sleep(next));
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
