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
 * `missing`: no CLI on the server's PATH. `off`: found, and turned off in settings.
 * Weavewing installs nothing, so every copy it finds belongs to the user and is never removed here.
 */
export const WingToolState = Schema.Literals(["missing", "on", "off"]);
export type WingToolState = typeof WingToolState.Type;

export const WingToolStatus = Schema.Struct({
  state: WingToolState,
  /** The release or build revision the CLI reports, when it answers. */
  version: Schema.optional(Schema.String),
});
export type WingToolStatus = typeof WingToolStatus.Type;

export const WingToolsStatus = Schema.Struct({ bitwing: WingToolStatus });
export type WingToolsStatus = typeof WingToolsStatus.Type;
