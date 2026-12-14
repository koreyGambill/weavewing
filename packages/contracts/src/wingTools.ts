import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Whether Weavewing uses a wing tool's CLI. Unset means on whenever the CLI is found. */
export const WingToolSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});

export const WingToolsSettings = Schema.Struct({
  bitwing: WingToolSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
});
export type WingToolsSettings = typeof WingToolsSettings.Type;

export const WingToolsSettingsPatch = Schema.Struct({
  bitwing: Schema.optionalKey(Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) })),
});

/**
 * `missing`: no CLI on the server's PATH and no copy Weavewing installed. `off`: found, and turned
 * off in settings.
 */
export const WingToolState = Schema.Literals(["missing", "on", "off"]);
export type WingToolState = typeof WingToolState.Type;

/** Why installing or removing a Weavewing-managed copy did not happen. */
export const WingToolLifecycleReason = Schema.Literals([
  "go-missing",
  "go-too-old",
  "offline",
  "provenance",
  "build-failed",
  /** Weavewing cannot prove it installed the copy, so it leaves it alone. */
  "not-owned",
  /** An install or removal is already running. */
  "busy",
  /** A copy is removed only while the tool is turned off. */
  "still-on",
  /** The copy in use is the user's own, which Weavewing never installs over or removes. */
  "not-managed",
]);
export type WingToolLifecycleReason = typeof WingToolLifecycleReason.Type;

export class WingToolLifecycleError extends Schema.TaggedError<WingToolLifecycleError>()(
  "WingToolLifecycleError",
  { reason: WingToolLifecycleReason, message: Schema.String },
) {}

/** What Weavewing can do about its own copy: install one while none is found, or report progress. */
export const WingToolInstall = Schema.Struct({
  state: Schema.Literals(["available", "installing", "removing", "failed"]),
  reason: Schema.optional(WingToolLifecycleReason),
});
export type WingToolInstall = typeof WingToolInstall.Type;

export const WingToolStatus = Schema.Struct({
  state: WingToolState,
  /** The release or build revision the CLI reports, when it answers. */
  version: Schema.optional(Schema.String),
  /**
   * Weavewing's own copy, which it can prove it installed. `in-use`: no Bitwing is on PATH, so this
   * copy runs. `unused`: the user's copy on PATH runs instead, and this one can be removed.
   */
  managed: Schema.optional(Schema.Literals(["in-use", "unused"])),
  install: Schema.optional(WingToolInstall),
});
export type WingToolStatus = typeof WingToolStatus.Type;

export const WingToolsStatus = Schema.Struct({ bitwing: WingToolStatus });
export type WingToolsStatus = typeof WingToolsStatus.Type;

export const WingToolLifecycleInput = Schema.Struct({ tool: Schema.Literal("bitwing") });
