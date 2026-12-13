import { DEFAULT_SERVER_SETTINGS, type WingToolsStatus } from "@weave/contracts";
import { resolveCommandPath } from "@weave/shared/shell";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ProcessRunner from "../processRunner.ts";
import { ServerSettingsService } from "../serverSettings.ts";

const decodeVersion = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      installed: Schema.optional(Schema.String),
      vcs_revision: Schema.optional(Schema.String),
    }),
  ),
);

/** Detects the wing tool CLIs on this server and applies the user's on and off settings. */
export class WingTools extends Context.Service<
  WingTools,
  {
    /** The Bitwing CLI found on this server's PATH, or null when it is turned off or missing. */
    readonly bitwingExecutable: Effect.Effect<string | null>;
    /** The current status, then a fresh one after each change to the on and off settings. */
    readonly status: Stream.Stream<WingToolsStatus>;
  }
>()("weave/wingTools/WingTools") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  const processes = yield* ProcessRunner.ProcessRunner;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  // An unreadable settings file keeps the default, which is on, as before these settings existed.
  const bitwingEnabled = settings.getSettings.pipe(
    Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
    Effect.map((current) => current.wingTools.bitwing.enabled),
  );
  const findBitwing = resolveCommandPath("bitwing").pipe(Effect.provideContext(context));

  const bitwingExecutable = Effect.gen(function* () {
    if (!(yield* bitwingEnabled)) return null;
    return yield* findBitwing;
  }).pipe(Effect.withSpan("WingTools.bitwingExecutable"));

  const probe = Effect.fn("WingTools.probe")(function* (
    enabled: boolean,
  ): Effect.fn.Return<WingToolsStatus> {
    const executable = yield* findBitwing;
    if (executable === null) return { bitwing: { state: "missing" } };
    const result = yield* processes
      .run({
        command: executable,
        args: ["version", "-o", "json"],
        timeout: "5 seconds",
        maxOutputBytes: 64 * 1024,
      })
      .pipe(Effect.option);
    const reported =
      Option.isSome(result) && result.value.code === 0
        ? decodeVersion(result.value.stdout)
        : Option.none();
    // Source builds report "(devel)" and identify themselves by revision instead.
    const version = Option.flatMap(reported, ({ installed, vcs_revision }) =>
      Option.fromNullishOr(
        installed && installed !== "(devel)" ? installed : vcs_revision?.slice(0, 12),
      ),
    );
    return {
      bitwing: {
        state: enabled ? "on" : "off",
        ...(Option.isSome(version) ? { version: version.value } : {}),
      },
    };
  });

  const status = Stream.unwrap(
    Effect.gen(function* () {
      const changes = yield* settings.subscribeChanges;
      const enabled = yield* bitwingEnabled;
      return Stream.concat(
        Stream.make(enabled),
        changes.pipe(Stream.map((current) => current.wingTools.bitwing.enabled)),
      ).pipe(Stream.changes, Stream.mapEffect(probe));
    }),
  );

  return WingTools.of({ bitwingExecutable, status });
});

export const layer = Layer.effect(WingTools, make);
