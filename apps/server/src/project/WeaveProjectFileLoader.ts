import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  LEGACY_PROJECT_FILE_NAME,
  WEAVE_PROJECT_FILE_NAME,
  type WeaveProjectFile,
} from "@weave/contracts";
import { WeaveProjectFileFromJson } from "@weave/shared/weaveProjectFile";

const decodeWeaveProjectFileJson = Schema.decodeEffect(WeaveProjectFileFromJson);

export class WeaveProjectFileLoadError extends Schema.TaggedError<WeaveProjectFileLoadError>()(
  "WeaveProjectFileLoadError",
  {
    operation: Schema.Literals(["read", "decode"]),
    workspaceRoot: Schema.String,
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} ${WEAVE_PROJECT_FILE_NAME} at ${this.filePath}.`;
  }
}

export class WeaveProjectFileLoader extends Context.Service<
  WeaveProjectFileLoader,
  {
    /** Never fails; missing/unreadable/invalid files return none, with warnings for invalid files. */
    readonly load: (workspaceRoot: string) => Effect.Effect<Option.Option<WeaveProjectFile>>;
  }
>()("weave/project/WeaveProjectFileLoader") {}

const logWeaveProjectFileLoadError = (error: WeaveProjectFileLoadError) =>
  Effect.logWarning(error).pipe(
    Effect.annotateLogs({
      operation: error.operation,
      workspaceRoot: error.workspaceRoot,
      filePath: error.filePath,
      errorTag: error._tag,
    }),
  );

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const load: WeaveProjectFileLoader["Service"]["load"] = Effect.fn("WeaveProjectFileLoader.load")(
    function* (workspaceRoot) {
      const read = (filePath: string) =>
        fileSystem.readFileString(filePath).pipe(
          Effect.asSome,
          Effect.catchTags({
            PlatformError: (error) =>
              error.reason._tag === "NotFound"
                ? Effect.succeed(Option.none<string>())
                : logWeaveProjectFileLoadError(
                    new WeaveProjectFileLoadError({
                      operation: "read",
                      workspaceRoot,
                      filePath,
                      cause: error,
                    }),
                  ).pipe(Effect.as(Option.none<string>())),
          }),
        );
      // A repository configured before the rename keeps its t3.json until it gains a weave.json.
      let filePath = path.join(workspaceRoot, WEAVE_PROJECT_FILE_NAME);
      let raw = yield* read(filePath);
      if (Option.isNone(raw)) {
        filePath = path.join(workspaceRoot, LEGACY_PROJECT_FILE_NAME);
        raw = yield* read(filePath);
      }
      if (Option.isNone(raw)) {
        return Option.none<WeaveProjectFile>();
      }
      return yield* decodeWeaveProjectFileJson(raw.value).pipe(
        Effect.asSome,
        Effect.catchTags({
          SchemaError: (error) =>
            logWeaveProjectFileLoadError(
              new WeaveProjectFileLoadError({
                operation: "decode",
                workspaceRoot,
                filePath,
                cause: error,
              }),
            ).pipe(Effect.as(Option.none<WeaveProjectFile>())),
        }),
      );
    },
  );

  return WeaveProjectFileLoader.of({ load });
});

export const layer = Layer.effect(WeaveProjectFileLoader, make);
