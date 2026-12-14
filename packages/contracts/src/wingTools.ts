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
  /** An install, removal or approval is already running. */
  "busy",
  /** A copy is removed only while the tool is turned off. */
  "still-on",
  /** The copy in use is the user's own, which Weavewing never installs over or removes. */
  "not-managed",
  /** The ledger or Bitwing build changed after it was shown, so it must be shown again. */
  "ledger-changed",
  /** Weavewing cannot tell which ledger the copy would open, so it will not open one. */
  "ledger-unknown",
  /** No ledger exists there, and Weavewing's copy never creates one on its own. */
  "ledger-missing",
  /** A person asked Weavewing's copy to create the ledger, and it could not. */
  "ledger-create-failed",
  "ledger-approval-failed",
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

/**
 * Whether Weavewing's own copy may open the machine's Bitwing ledger, which a new build can upgrade.
 * Until `approved` it stays unused; `missing` means it creates one only when a person asks. Once
 * approved it runs against exactly that local file, never a remote, with a home of its own.
 */
export const WingToolLedger = Schema.Struct({
  state: Schema.Literals(["needs-approval", "approved", "blocked", "missing"]),
  /**
   * Where the ledger is: under the home directory as `~/…`; elsewhere only its file name, since
   * any reader of status sees this.
   */
  location: Schema.optional(Schema.String),
  /** Whether a ledger is already there, which the copy may upgrade, or one would be created. */
  exists: Schema.optional(Schema.Boolean),
  /** Names this ledger and build; an approval must quote it, so a change is never approved blind. */
  key: Schema.optional(Schema.String),
});
export type WingToolLedger = typeof WingToolLedger.Type;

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
  /** Present while Weavewing's own copy is the one in use. */
  ledger: Schema.optional(WingToolLedger),
});
export type WingToolStatus = typeof WingToolStatus.Type;

export const WingToolsStatus = Schema.Struct({ bitwing: WingToolStatus });
export type WingToolsStatus = typeof WingToolsStatus.Type;

export const WingToolLifecycleInput = Schema.Struct({ tool: Schema.Literal("bitwing") });

export const WingToolLedgerApprovalInput = Schema.Struct({
  tool: Schema.Literal("bitwing"),
  key: Schema.String,
});
