/** How a settings file is read and written, the computer's `settings.json` or a further profile's. */
import {
  DEFAULT_SERVER_SETTINGS,
  globalIdleCompaction,
  keepUnknownOverrideKeys,
  ProjectId,
  ProjectSettingsOverrides,
  type ProviderInstanceConfig,
  ResponseStreamingMode,
  ServerSettings,
  ServerSettingsError,
  withIdleCompaction,
} from "@weave/contracts";
import { fromJsonStringPretty, fromLenientJson } from "@weave/shared/schemaJson";
import { deriveLegacyProjectOverrides } from "@weave/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import type { ManagedSettings } from "./policy/managedSettings.ts";

const encodeServerSettings = Schema.encodeEffect(ServerSettings);
const encodeServerSettingsJson = Schema.encodeUnknownEffect(fromJsonStringPretty(ServerSettings));
const decodeServerSettings = Schema.decodeUnknownEffect(ServerSettings);

const isSettingsError = Schema.is(ServerSettingsError);
/** Why a file could not be read, where it isn't simply damaged. */
export const readProblem = (
  error: unknown,
): { readonly isForbidden?: true; readonly isMissing?: true } => {
  const cause = isSettingsError(error) ? error.cause : error;
  if (!(cause instanceof PlatformError.PlatformError)) return {};
  if (cause.reason._tag === "PermissionDenied") return { isForbidden: true };
  return cause.reason._tag === "NotFound" ? { isMissing: true } : {};
};

/**
 * What applies while nobody can read what the user chose: agents ask first and reach nothing extra.
 */
export const strictSettings = (settings: ServerSettings): ServerSettings => ({
  ...settings,
  defaultRuntimeMode: "approval-required",
  enableAgentBrowserAccess: false,
  enableAgentDeviceAccess: false,
  outsideWorkspaceEditGrants: [],
  // Never resume threads or make Weave worktrees on a guess: the file may forbid both.
  continueThreadsAfterServerUpdate: false,
  worktreeProvider: "off",
});

// Conflicting flags resolve to false to preserve user disables.
export const foldProviderInstanceEnabledFlags = (settings: ServerSettings): ServerSettings => {
  let changed = false;
  const providerInstances: Record<string, ProviderInstanceConfig> = {};
  for (const [instanceId, instance] of Object.entries(settings.providerInstances)) {
    const config = instance.config;
    // Leave malformed flags for driver schema validation rather than silently repairing them.
    if (
      config === null ||
      typeof config !== "object" ||
      Array.isArray(config) ||
      typeof (config as { readonly enabled?: unknown }).enabled !== "boolean"
    ) {
      providerInstances[instanceId] = instance;
      continue;
    }
    const { enabled: configEnabled, ...restConfig } = config as Record<string, unknown> & {
      readonly enabled: boolean;
    };
    const resolved =
      instance.enabled === false || configEnabled === false
        ? false
        : (instance.enabled ?? configEnabled);
    changed = true;
    providerInstances[instanceId] = {
      ...instance,
      enabled: resolved,
      config: restConfig,
    } satisfies ProviderInstanceConfig;
  }
  if (!changed) {
    return settings;
  }
  return {
    ...settings,
    providerInstances: providerInstances as ServerSettings["providerInstances"],
  };
};

export const normalizeServerSettings = (
  settings: ServerSettings,
): Effect.Effect<ServerSettings, ServerSettingsError> =>
  encodeServerSettings(settings).pipe(
    Effect.flatMap(decodeServerSettings),
    Effect.map(foldProviderInstanceEnabledFlags),
    Effect.map((next) => withIdleCompaction(next, globalIdleCompaction(next))),
    Effect.map((next) => ({ ...next, ...deriveLegacyProjectOverrides(next) })),
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath: "<memory>",
          operation: "normalize",
          cause,
        }),
    ),
  );

// Accept retired token delivery only on load so one old value cannot reset all settings.
const PersistedResponseStreamingMode = Schema.Union([
  ResponseStreamingMode,
  Schema.Literal("token"),
]).pipe(
  Schema.decodeTo(
    ResponseStreamingMode,
    SchemaTransformation.transform({
      decode: (mode) => (mode === "token" ? "paragraph" : mode),
      encode: (mode) => mode,
    }),
  ),
);
const PersistedServerSettings = Schema.Struct({
  ...ServerSettings.fields,
  responseStreamingMode: PersistedResponseStreamingMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("paragraph" as const)),
  ),
  projectSettingsOverrides: Schema.Record(
    ProjectId,
    keepUnknownOverrideKeys(
      Schema.Struct({
        ...ProjectSettingsOverrides.fields,
        responseStreamingMode: Schema.optionalKey(PersistedResponseStreamingMode),
      }),
    ),
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
});
// Parse first and decode second, so a managed policy can fill its defaults in between.
export const decodeSettingsFileJsonExit = Schema.decodeUnknownExit(fromLenientJson(Schema.Unknown));

/**
 * The questions switch became the waiting-cards switch, which also covers user tasks; a file
 * that stored the old one keeps its choice.
 */
const foldRetiredSettingKeys = (stored: unknown): unknown => {
  if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return stored;
  const { agentQuestionsEnabled, ...rest } = stored as Record<string, unknown>;
  return typeof agentQuestionsEnabled === "boolean" && !("waitingCardsEnabled" in rest)
    ? { ...rest, waitingCardsEnabled: agentQuestionsEnabled }
    : rest;
};
const decodePersistedServerSettingsExit = Schema.decodeUnknownExit(PersistedServerSettings);

/** Reads a settings file, the computer's or a further profile's. */
export function decodeSettingsFile(
  raw: string,
  managed: ManagedSettings,
): Exit.Exit<{ readonly settings: ServerSettings; readonly stored: unknown }, Schema.SchemaError> {
  const parsed = decodeSettingsFileJsonExit(raw);
  if (Exit.isFailure(parsed)) return Exit.failCause(parsed.cause);
  const stored = parsed.value;
  return Exit.map(
    decodePersistedServerSettingsExit(managed.withDefaults(foldRetiredSettingKeys(stored))),
    (settings) => ({ settings, stored }),
  );
}
const ATOMIC_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  "backgroundActivity",
  "automaticGitFetchInterval",
  "providerHealthRefreshInterval",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
  "textGenerationModelSelection",
  "fallbackModelSelection",
  "pullRequestMergeMethod",
  // Empty by default, these hold one whole value, which a managed policy can default.
  ...Object.entries(DEFAULT_SERVER_SETTINGS).flatMap(([key, value]) =>
    value === null ? [key] : [],
  ),
]);

function stripDefaultServerSettings(current: unknown, defaults: unknown): unknown | undefined {
  if (Array.isArray(current) || Array.isArray(defaults)) {
    return Equal.equals(current, defaults) ? undefined : current;
  }

  if (
    current !== null &&
    defaults !== null &&
    typeof current === "object" &&
    typeof defaults === "object"
  ) {
    const currentRecord = current as Record<string, unknown>;
    const defaultsRecord = defaults as Record<string, unknown>;
    const next: Record<string, unknown> = {};

    for (const key of Object.keys(currentRecord)) {
      if (ATOMIC_SETTINGS_KEYS.has(key)) {
        if (!Equal.equals(currentRecord[key], defaultsRecord[key])) {
          next[key] = currentRecord[key];
        }
      } else {
        const stripped = stripDefaultServerSettings(currentRecord[key], defaultsRecord[key]);
        if (stripped !== undefined) {
          next[key] = stripped;
        }
      }
    }

    return Object.keys(next).length > 0 ? next : undefined;
  }

  return Object.is(current, defaults) ? undefined : current;
}

/**
 * What a settings file holds: only what differs from the defaults. `stored` is the file before this
 * write, asked for only where a policy sets defaults.
 */
export const encodeSettingsFile = Effect.fnUntraced(function* <E, R>(
  settings: ServerSettings,
  managed: ManagedSettings,
  stored: Effect.Effect<unknown, E, R>,
) {
  const stripped = stripDefaultServerSettings(settings, managed.defaults) ?? {};
  const json = yield* encodeServerSettingsJson(
    managed.keepStored === undefined
      ? stripped
      : managed.keepStored(stripped, settings, yield* stored, (key) =>
          ATOMIC_SETTINGS_KEYS.has(key),
        ),
  );
  return `${json}\n`;
});
