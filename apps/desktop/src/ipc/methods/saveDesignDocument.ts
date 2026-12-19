import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Electron from "electron";

export const MAX_DESIGN_DOCUMENT_BYTES = 1024 * 1024;

export class SaveDesignDocumentError extends Schema.TaggedError<SaveDesignDocumentError>()(
  "SaveDesignDocumentError",
  { message: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {}

export const saveDesignDocument = Effect.fn("desktop.saveDesignDocument")(function* <E>(
  directory: string,
  body: string,
  chooseFile: (
    options: Electron.SaveDialogOptions,
  ) => Effect.Effect<Electron.SaveDialogReturnValue, E>,
) {
  if (!body.isWellFormed() || Buffer.byteLength(body, "utf8") > MAX_DESIGN_DOCUMENT_BYTES) {
    return yield* new SaveDesignDocumentError({
      message: "Design documents must be valid UTF-8 and at most 1 MiB.",
    });
  }

  const path = yield* Path.Path;
  const { canceled, filePath } = yield* chooseFile({
    title: "Save design document",
    defaultPath: path.join(directory, "Design.md"),
    filters: [{ name: "Markdown", extensions: ["md"] }],
  });
  if (canceled) return null;
  if (!filePath || !path.isAbsolute(filePath) || path.extname(filePath).toLowerCase() !== ".md") {
    return yield* new SaveDesignDocumentError({
      message: "Choose a destination with a .md extension.",
    });
  }

  const fs = yield* FileSystem.FileSystem;
  yield* fs.writeFileString(filePath, body, { flag: "wx", mode: 0o600 }).pipe(
    Effect.mapError(
      (cause) =>
        new SaveDesignDocumentError({
          message:
            cause.reason._tag === "AlreadyExists"
              ? "A file already exists at that destination. Choose a new name."
              : "Could not save the design document.",
          cause,
        }),
    ),
  );
  return filePath;
});
