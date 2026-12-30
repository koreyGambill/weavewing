import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ScriptPath = TrimmedNonEmptyString.check(Schema.isMaxLength(4_096));

export const ScriptRunId = TrimmedNonEmptyString.pipe(Schema.brand("ScriptRunId"));
export type ScriptRunId = typeof ScriptRunId.Type;

export const ScriptRunState = Schema.Literals([
  "running",
  "succeeded",
  "failed",
  "stopped",
  "timed-out",
  /** The server ended while the script was running. */
  "interrupted",
]);
export type ScriptRunState = typeof ScriptRunState.Type;

export const ScriptRun = Schema.Struct({
  id: ScriptRunId,
  startedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
  state: ScriptRunState,
  exitCode: Schema.NullOr(Schema.Int),
  /** Why it failed, when the exit code does not say it. */
  error: Schema.NullOr(Schema.String),
});
export type ScriptRun = typeof ScriptRun.Type;

/** A file of the user's that Weavewing runs. The file stays where it is and is read fresh. */
export const Script = Schema.Struct({
  path: ScriptPath,
  name: TrimmedNonEmptyString,
  about: Schema.optionalKey(TrimmedNonEmptyString),
  /** The file its result is in. Absent: the result is what it prints. */
  outputFile: Schema.optionalKey(ScriptPath),
  timeLimitMinutes: NonNegativeInt,
  /** Listed because the user added it, not because of a header. Only these can be taken off. */
  added: Schema.Boolean,
  /** Why it cannot run on this computer. */
  unavailable: Schema.optionalKey(Schema.String),
  /** The file is not the one that ran last. */
  changed: Schema.Boolean,
  lastRun: Schema.NullOr(ScriptRun),
});
export type Script = typeof Script.Type;

export const ScriptFolder = Schema.Struct({
  path: ScriptPath,
  scripts: Schema.Array(Script),
  /** Names of the files that could run too but have no header and were not added. */
  otherFiles: Schema.Array(Schema.String),
  /** Why the folder cannot be read, or why files are missing from it. */
  problem: Schema.optionalKey(Schema.String),
});
export type ScriptFolder = typeof ScriptFolder.Type;

export const ScriptsSnapshot = Schema.Struct({ folders: Schema.Array(ScriptFolder) });
export type ScriptsSnapshot = typeof ScriptsSnapshot.Type;

export const ScriptsSubscribeInput = Schema.Struct({});
export type ScriptsSubscribeInput = typeof ScriptsSubscribeInput.Type;

export const ScriptsUpdateInput = Schema.Union([
  Schema.TaggedStruct("addFolder", { path: ScriptPath }),
  Schema.TaggedStruct("removeFolder", { path: ScriptPath }),
  /** Lists a file that has no header. A header it gets later wins over what is given here. */
  Schema.TaggedStruct("addFile", {
    path: ScriptPath,
    name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
    outputFile: Schema.optionalKey(ScriptPath),
  }),
  Schema.TaggedStruct("removeFile", { path: ScriptPath }),
]);
export type ScriptsUpdateInput = typeof ScriptsUpdateInput.Type;

export const ScriptInput = Schema.Struct({ path: ScriptPath });
export type ScriptInput = typeof ScriptInput.Type;

/** How many characters of a run's output are sent. The server keeps more. */
export const SCRIPT_OUTPUT_SHOWN_CHARS = 100_000;

/**
 * What the script's newest run printed, normal and error output in the order it arrived. The first
 * event replaces what a client shows, and so does the first one of a later run.
 */
export const ScriptOutputEvent = Schema.Struct({
  runId: Schema.NullOr(ScriptRunId),
  text: Schema.String,
  append: Schema.Boolean,
  /** Earlier output is missing before this text. */
  cut: Schema.Boolean,
});
export type ScriptOutputEvent = typeof ScriptOutputEvent.Type;

export class ScriptError extends Schema.TaggedError<ScriptError>()("ScriptError", {
  reason: Schema.Literals([
    "folder-not-found",
    "too-many-folders",
    "script-not-found",
    "cannot-run",
    "already-running",
    /** Its run from before a restart has not ended yet. */
    "still-ending",
    "not-running",
    "storage",
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "folder-not-found":
        return "This folder was not found on that computer.";
      case "too-many-folders":
        return "No more folders can be added. Remove one first.";
      case "script-not-found":
        return "This script is no longer in one of the chosen folders.";
      case "cannot-run":
        return "This file cannot run on that computer.";
      case "already-running":
        return "This script is already running.";
      case "still-ending":
        return "This script's run from before a restart is still being ended.";
      case "not-running":
        return "This script is not running.";
      case "storage":
        return "Could not read or save the scripts.";
    }
  }
}
