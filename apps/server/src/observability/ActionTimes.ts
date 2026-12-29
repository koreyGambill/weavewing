import * as NodeOS from "node:os";

import { writeFileStringAtomically } from "@weave/shared/atomicWrite";
import type { TraceRecord } from "@weave/shared/observability";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { GitRoute } from "../process/GitStarter.ts";

const KEEP_DAYS = 90;
/** A version has up to three entries: without the Git starter, and with it on and off. */
const MAX_ENTRIES_PER_DAY = 20;
const SAVE_INTERVAL = "10 minutes";
const DAY_FILE = /^\d{4}-\d\d-\d\d\.json$/;

/** Actions the page reports only when they are slow, so their times cannot be compared. */
export const ONLY_SLOW = "Only slow ones: ";

/** First match wins. Only the `web.` spans come from the page; all others cover the server alone. */
const ACTIONS: ReadonlyArray<readonly [action: string, spans: RegExp]> = [
  [`${ONLY_SLOW}click`, /^web\.input\.slow:pointer$/],
  [`${ONLY_SLOW}key press`, /^web\.input\.slow:key$/],
  [`${ONLY_SLOW}page stood still`, /^web\.frame\.long$/],
  ["First load: thread list", /^environment\.orchestration\.shellSnapshot$/],
  ["First load: live updates", /^ws\.orchestrationV2\.subscribeShell$/],
  ["First load: settings and providers", /^ws\.loadServerConfig$/],
  [
    "Open a thread",
    /^(ws\.orchestrationV2\.subscribeThread|environment\.orchestration\.threadBoundedSnapshot)$/,
  ],
  ["Load older messages", /^environment\.orchestration\.threadHistoryPage$/],
  ["Load older threads", /^ws\.rpc\.orchestration\.getOlderSettledThreads$/],
  ["Send a message", /^dispatch:(message\.|run\.|queued-run\.|thread\.launch)/],
  // The send returns before these, so only they show how long the agent waits to begin.
  ["Start the agent's turn", /^orchestrationV2\.providerTurnStart\.start$/],
  ["Start a turn: read the chat to replay", /^readChatReplaySource$/],
  ["Mark a thread as read", /^dispatch:thread\.visit$/],
  ["Change a thread", /^(dispatch:|ws\.rpc\.orchestration\.launchThread$)/],
  ["Arcs and goals", /^ws\.rpc\.(groups|workMap)\./],
  ["Search", /^ws\.rpc\.(orchestration\.searchThread|links\.)/],
  ["Questions: save a draft", /^ws\.rpc\.threadWorkspace\.questionDraft$/],
  ["Questions: answer", /^ws\.rpc\.threadWorkspace\.questionUpdate$/],
  ["Thread side panel", /^ws\.rpc\.(threadWorkspace|threadRecord|threadInsights|threadNotes)\./],
  [
    "Work tabs",
    /^ws\.rpc\.(bitwing|pullRequests|channels|decisions|throughput|scheduledTasks|messageFollowUps)\./,
  ],
  ["Show changes", /^ws\.rpc\.(review\.|orchestration\.get(Turn|FullThread)Diff)/],
  ["Files and branches", /^ws\.rpc\.(projects|filesystem|vcs|git)\./],
  ["Settings", /^ws\.rpc\.server\.(?!probe|reportClientActivity)/],
];

/** These spans last as long as the subscription, so they time nothing a person waits for. */
const STREAM_RPC = /[sS]ubscribe|terminal\.(attach|observe)|searchThreadStream/;

/** A page can send any value, and `String` throws for some. */
const text = (value: unknown) => (typeof value === "string" ? value : "");

const actionOf = ({ name, attributes }: TraceRecord) => {
  const key =
    name === "ws.rpc.orchestration.dispatchCommand"
      ? `dispatch:${text(attributes["orchestration_v2.command_type"])}`
      : name === "web.input.slow"
        ? `${name}:${text(attributes["weave.input"])}`
        : name;
  if (STREAM_RPC.test(key) && !key.startsWith("ws.orchestrationV2.")) return undefined;
  return ACTIONS.find(([, spans]) => spans.test(key))?.[0];
};

/**
 * One day, with its versions in the order in which they last started. `load` adds up the 15-minute load
 * average of `saves` saves. An action has the number of times per bucket: unlike percentiles, those of
 * several days can be added.
 */
export const DayTimes = Schema.fromJsonString(
  Schema.mutable(
    Schema.Array(
      Schema.Struct({
        version: Schema.String,
        load: Schema.mutableKey(Schema.Finite),
        saves: Schema.mutableKey(Schema.Finite),
        actions: Schema.Record(
          Schema.String,
          Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(Schema.Finite))),
        ),
      }),
    ),
  ),
);
const decodeDay = Schema.decodeEffect(DayTimes);
const encodeDay = Schema.encodeEffect(DayTimes);
type VersionTimes = (typeof DayTimes.Type)[number];

/** Each bucket is 10% longer than the one before, so a stored time is off by 5% at most. */
export const bucketMs = (bucket: number) => 1.1 ** bucket;

/**
 * Counts how long each action took, in one small file per day: the trace file rotates too soon to
 * compare versions. A file holds action names from the list above, numbers and the app's version.
 */
export const make = Effect.fn("ActionTimes.make")(function* (options: {
  readonly directory: string;
  readonly version: string;
  /** Splits a version's times, asked at each record. */
  readonly gitStarter?: () => GitRoute;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fileOf = (day: string) => path.join(options.directory, `${day}.json`);

  const openToday = Effect.gen(function* () {
    const now = yield* DateTime.now;
    const day = DateTime.formatIsoDateUtc(now);
    const oldest = DateTime.formatIsoDateUtc(DateTime.subtract(now, { days: KEEP_DAYS }));
    yield* fs.readDirectory(options.directory).pipe(
      Effect.map((names) => names.filter((name) => DAY_FILE.test(name) && name < oldest)),
      Effect.flatMap(Effect.forEach((name) => fs.remove(path.join(options.directory, name)))),
      Effect.ignore,
    );
    // A missing or damaged file starts the day anew.
    const versions = yield* fs.readFileString(fileOf(day)).pipe(
      Effect.flatMap(decodeDay),
      Effect.orElseSucceed((): typeof DayTimes.Type => []),
    );
    return { day, versions: [...versions], changed: false };
  });
  const own = (): VersionTimes => {
    const side = options.gitStarter?.().side;
    const version = options.version + (side === undefined ? "" : ` | git starter ${side}`);
    const { versions } = current;
    if (versions.at(-1)?.version !== version) {
      const at = versions.findIndex((entry) => entry.version === version);
      const [entry = { version, load: 0, saves: 0, actions: {} }] =
        at < 0 ? [] : versions.splice(at, 1);
      versions.push(entry);
      versions.splice(0, versions.length - MAX_ENTRIES_PER_DAY);
    }
    return versions.at(-1)!;
  };
  let current = yield* openToday;

  // Writes the whole day in one step, so a crash loses the last minutes and a restart adds nothing twice.
  const save = Effect.gen(function* () {
    if (current.changed) {
      current.changed = false;
      const entry = own();
      entry.load += NodeOS.loadavg()[2] ?? 0;
      entry.saves += 1;
      const contents = yield* encodeDay(current.versions);
      yield* writeFileStringAtomically({ filePath: fileOf(current.day), contents });
    }
    if (DateTime.formatIsoDateUtc(yield* DateTime.now) !== current.day) current = yield* openToday;
  }).pipe(
    Effect.catch(() =>
      Effect.logWarning("action times write failed", { directory: options.directory }),
    ),
    Effect.uninterruptible,
    Effect.withTracerEnabled(false),
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
  );
  yield* Effect.addFinalizer(() => save);
  yield* Effect.sleep(SAVE_INTERVAL).pipe(Effect.andThen(save), Effect.forever, Effect.forkScoped);

  return {
    save,
    /** Runs for every span, so it only looks up a name and adds one. */
    add: (record: TraceRecord) => {
      const action = actionOf(record);
      if (action === undefined || ("exit" in record && record.exit._tag !== "Success")) return;
      const ms = Math.min(Math.max(record.durationMs, 0.1), 600_000);
      const bucket = Math.round(Math.log(ms) / Math.log(1.1));
      if (Number.isNaN(bucket)) return;
      // Git went both ways during it, so it says nothing about either.
      if (Number(record.startTimeUnixNano) / 1e6 < (options.gitStarter?.().since ?? 0)) return;
      const counts = (own().actions[action] ??= {});
      counts[bucket] = (counts[bucket] ?? 0) + 1;
      current.changed = true;
    },
  };
});
