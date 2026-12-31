import {
  type CommandId,
  DEFAULT_SERVER_SETTINGS,
  compactionConnectionGeneration,
  ModelSelection,
  ProjectId,
  ProjectScript,
  keepUnknownOverrideKeys,
  ProjectSettingsOverrides,
  type ProjectUpdatePayload,
  type ProviderInstanceConfig,
  type ProviderInstanceMutation,
  type ProviderCompactionReplacement,
  defaultInstanceIdForDriver,
  isProviderDriverKind,
  isUnconfiguredDefaultInstanceEnabled,
  ProviderDriverKind,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  ResponseStreamingMode,
  ServerSettings,
  ServerSettingsError,
  type ServerSettingsPatch,
  type WorktreeProvider,
  type ManagedPolicySummary,
  globalIdleCompaction,
  type McpServerName,
  type McpServerProjectOverride,
  withIdleCompaction,
} from "@weave/contracts";
import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { writeFileStringAtomically } from "@weave/shared/atomicWrite";
import { redactConfiguredUrl } from "@weave/shared/httpObservability";
import { resolveSymlinkTarget } from "@weave/shared/symlink";
import * as ServerConfig from "./config.ts";
import { type DeepPartial, deepMerge } from "@weave/shared/Struct";
import { fromJsonStringPretty, fromLenientJson } from "@weave/shared/schemaJson";
import {
  applyServerSettingsPatch,
  deriveLegacyProjectOverrides,
} from "@weave/shared/serverSettings";
import {
  MINIMUM_SETTLED_WORKTREE_DAYS,
  resolveWorktreeCleanup,
  worktreeCleanupDays,
  worktreeCleanupRules,
} from "@weave/shared/projectSettings";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import type { ManagedSettings } from "./policy/managedSettings.ts";
import { secretProviderDefinitions } from "./secrets/secretProviderDefinitions.ts";
import {
  readSecretFieldValues,
  sourceControlHostSecretName,
} from "./sourceControl/sourceControlHostSecrets.ts";

import {
  mapSettingsSecrets,
  withoutRemovedSecretProviderReferences,
  SECRET_REDACTED,
  type SettingsSecret,
} from "./settingsSecrets.ts";

export {
  resolveReviewGuideModelSelection,
  resolveSourceControlWriterModelSelection,
} from "@weave/shared/serverSettings";

const encodeServerSettings = Schema.encodeEffect(ServerSettings);
const encodeServerSettingsJson = Schema.encodeUnknownEffect(fromJsonStringPretty(ServerSettings));
const decodeServerSettings = Schema.decodeUnknownEffect(ServerSettings);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// Conflicting flags resolve to false to preserve user disables.
const foldProviderInstanceEnabledFlags = (settings: ServerSettings): ServerSettings => {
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

export function redactServerSettingsForClient(settings: ServerSettings): ServerSettings {
  const redacted = mapSettingsSecrets(settings, (secret) =>
    secret.sensitive
      ? { value: "", redacted: secret.redacted || secret.value.length > 0 }
      : { value: secret.value, redacted: false },
  );
  return {
    ...redacted,
    observability: mapObservabilityUrls(redacted.observability, redactConfiguredUrl),
    secretProviders: withoutUnknownSecretProviderConfigs(redacted),
  };
}

const mapObservabilityUrls = (
  observability: ServerSettings["observability"],
  f: (url: string, key: keyof ServerSettings["observability"]) => string,
): ServerSettings["observability"] => ({
  otlpTracesUrl: f(observability.otlpTracesUrl, "otlpTracesUrl"),
  otlpMetricsUrl: f(observability.otlpMetricsUrl, "otlpMetricsUrl"),
  otlpLogsUrl: f(observability.otlpLogsUrl, "otlpLogsUrl"),
});

const URL_CREDENTIAL_PLACEHOLDER = "REDACTED";

// Keep the original encoding of each query value, including values in signed URLs.
const collectorQueryFields = (url: URL) =>
  url.search
    .slice(1)
    .split("&")
    .map((part) => {
      const separator = part.indexOf("=");
      return separator === -1
        ? { key: part, value: undefined }
        : { key: part.slice(0, separator), value: part.slice(separator + 1) };
    });

function restoreCollectorUrl(saved: string, edited: string): string {
  if (edited === saved || !edited.includes(URL_CREDENTIAL_PLACEHOLDER)) return edited;
  const redacted = redactConfiguredUrl(saved);
  if (edited === redacted) return saved;
  if (redacted === saved) return edited;

  const previous = URL.parse(saved);
  const next = URL.parse(edited);
  const missingCredentials = () => new Error("Replace the redacted values in the collector URL.");
  if (previous === null || next === null) throw missingCredentials();

  const keepUser = next.username === URL_CREDENTIAL_PLACEHOLDER;
  const keepPassword = next.password === URL_CREDENTIAL_PLACEHOLDER;
  const query = collectorQueryFields(next);
  if (
    !keepUser &&
    !keepPassword &&
    !query.some(({ value }) => value === URL_CREDENTIAL_PLACEHOLDER)
  ) {
    return edited;
  }
  if (previous.origin === "null" || previous.origin !== next.origin) throw missingCredentials();

  if (keepUser) next.username = previous.username;
  if (keepPassword) next.password = previous.password;

  const savedGroups = Map.groupBy(
    collectorQueryFields(previous).filter(({ value }) => value !== undefined),
    ({ key }) => key,
  );
  const editedGroups = Map.groupBy(
    query.filter(({ value }) => value !== undefined),
    ({ key }) => key,
  );
  for (const [key, fields] of editedGroups) {
    if (!fields.some(({ value }) => value === URL_CREDENTIAL_PLACEHOLDER)) continue;
    const savedFields = savedGroups.get(key);
    // A duplicate whose index changed cannot be identified by its redacted value.
    if (
      savedFields === undefined ||
      (savedFields.length > 1 && savedFields.length !== fields.length)
    ) {
      throw missingCredentials();
    }
    for (const [index, field] of fields.entries()) {
      if (field.value !== URL_CREDENTIAL_PLACEHOLDER) continue;
      const savedValue = savedFields[index]?.value;
      if (savedValue === undefined) throw missingCredentials();
      field.value = savedValue;
    }
  }
  next.search = query
    .map(({ key, value }) => (value === undefined ? key : `${key}=${value}`))
    .join("&");
  return next.href;
}

// A newer kind's config may hold credentials this build cannot recognize, so it never leaves the server.
function withoutUnknownSecretProviderConfigs(
  settings: ServerSettings,
): ServerSettings["secretProviders"] {
  return Object.fromEntries(
    Object.entries(settings.secretProviders).map(([id, entry]) => {
      if (secretProviderConfigGuards.has(entry.kind)) return [id, entry];
      const { config: _config, ...envelope } = entry;
      return [id, envelope];
    }),
  ) as ServerSettings["secretProviders"];
}

function refreshCompactionConnectionGenerations(
  previous: ServerSettings,
  next: ServerSettings,
): ServerSettings {
  const previousInstances = previous.providerInstances;
  const nextInstances = next.providerInstances;
  const generations = { ...previous.compactionConnectionGenerations };
  for (const key of new Set([...Object.keys(previousInstances), ...Object.keys(nextInstances)])) {
    const instanceId = ProviderInstanceId.make(key);
    const before = Object.hasOwn(previousInstances, instanceId)
      ? previousInstances[instanceId]?.driver
      : undefined;
    const after = Object.hasOwn(nextInstances, instanceId)
      ? nextInstances[instanceId]?.driver
      : undefined;
    if (before === after) continue;
    if (
      before !== "codex" &&
      before !== "claudeAgent" &&
      after !== "codex" &&
      after !== "claudeAgent"
    )
      continue;
    // Saving settings for an implicit built-in connection only materializes its envelope.
    if (before === undefined && String(instanceId) === after) continue;
    generations[instanceId] = SecureRandom.uuidV4Unsafe();
  }
  return { ...next, compactionConnectionGenerations: generations };
}

function applySettingsPatchWithCompactionGenerations(
  current: ServerSettings,
  patch: ServerSettingsPatch,
): ServerSettings {
  const patched = applyServerSettingsPatch(current, patch);
  const resetReceipts = Object.entries(patch.projectSettingsOverrides ?? {}).flatMap(
    ([id, override]) => {
      const stored = current.projectSettingsOverrides[ProjectId.make(id)];
      return override === null && stored && "lastProjectDefaultsCommandId" in stored
        ? [[id, { lastProjectDefaultsCommandId: stored.lastProjectDefaultsCommandId }] as const]
        : [];
    },
  );
  const next =
    resetReceipts.length === 0
      ? patched
      : {
          ...patched,
          projectSettingsOverrides: {
            ...patched.projectSettingsOverrides,
            ...Object.fromEntries(resetReceipts),
          },
        };
  return patch.providerInstances === undefined
    ? next
    : refreshCompactionConnectionGenerations(current, next);
}

export function applyProviderInstanceMutation(
  settings: ServerSettings,
  mutation: ProviderInstanceMutation,
): ServerSettings {
  const providerInstances = { ...settings.providerInstances };
  if (mutation.operation === "setUsageAccess") {
    providerInstances[mutation.instanceId] = {
      ...(providerInstances[mutation.instanceId] ?? { driver: mutation.driver }),
      usageAccess: mutation.usageAccess,
    };
  } else if (mutation.operation === "setCompaction" || mutation.operation === "replaceCompaction") {
    const current = Object.hasOwn(providerInstances, mutation.instanceId)
      ? providerInstances[mutation.instanceId]
      : undefined;
    const updated =
      mutation.operation === "replaceCompaction"
        ? {
            ...settings,
            compactionConnectionGenerations: {
              ...settings.compactionConnectionGenerations,
              [mutation.instanceId]: SecureRandom.uuidV4Unsafe(),
            },
          }
        : settings;
    if (current === undefined && mutation.value === null) return updated;
    const config =
      typeof current?.config === "object" && current.config !== null ? { ...current.config } : {};
    const { driver, value } = mutation;
    if (driver === "codex") {
      if (value?.driver === "codex") {
        Object.assign(config, { autoCompaction: { limit: value.limit, scope: value.scope } });
      } else {
        Reflect.deleteProperty(config, "autoCompaction");
      }
    } else if (value?.driver === "claudeAgent") {
      Object.assign(config, { autoCompactWindow: String(value.window) });
    } else {
      Reflect.deleteProperty(config, "autoCompactWindow");
    }
    providerInstances[mutation.instanceId] = { ...current, driver, config };
    return { ...updated, providerInstances };
  } else if (mutation.operation === "upsert" || mutation.operation === "create") {
    const current = providerInstances[mutation.instanceId];
    const { usageAccess: _usageAccess, ...next } = mutation.instance;
    providerInstances[mutation.instanceId] =
      current?.driver === next.driver && current.usageAccess !== undefined
        ? { ...next, usageAccess: current.usageAccess }
        : next;
  } else {
    delete providerInstances[mutation.instanceId];
  }
  return refreshCompactionConnectionGenerations(settings, { ...settings, providerInstances });
}

const secretProviderConfigGuards = new Map(
  secretProviderDefinitions.definitions.map((definition) => [
    definition.kind as string,
    Schema.is(definition.configSchema),
  ]),
);

// Rejects a kind this server has not loaded rather than storing a config it cannot check.
function ensureSecretProviderWritesAllowed(
  patch: ServerSettingsPatch,
  settingsPath: string,
): Effect.Effect<void, ServerSettingsError> {
  for (const [id, entry] of Object.entries(patch.secretProviders ?? {})) {
    if (entry === null) continue;
    const isConfig = secretProviderConfigGuards.get(entry.kind);
    const problem =
      isConfig === undefined
        ? `Unsupported secret provider kind: ${entry.kind}.`
        : isConfig(entry.config)
          ? undefined
          : `Invalid ${entry.kind} config for secret provider ${id}.`;
    if (problem !== undefined) {
      return Effect.fail(
        new ServerSettingsError({
          settingsPath,
          operation: "write-secret-provider",
          cause: new Error(problem),
        }),
      );
    }
  }
  return Effect.void;
}

function ensureProviderInstanceMutationAllowed(
  settings: ServerSettings,
  mutation: ProviderInstanceMutation,
  settingsPath: string,
): Effect.Effect<void, ServerSettingsError> {
  if (
    mutation.operation === "setUsageAccess" ||
    mutation.operation === "setCompaction" ||
    mutation.operation === "replaceCompaction"
  ) {
    const current = Object.hasOwn(settings.providerInstances, mutation.instanceId)
      ? settings.providerInstances[mutation.instanceId]
      : undefined;
    const isDefault =
      isUnconfiguredDefaultInstanceEnabled(mutation.instanceId) &&
      mutation.instanceId === defaultInstanceIdForDriver(mutation.driver);
    const invalidCompaction =
      mutation.operation !== "setUsageAccess" &&
      ((mutation.driver !== "codex" && mutation.driver !== "claudeAgent") ||
        (mutation.value !== null && mutation.value.driver !== mutation.driver));
    if (invalidCompaction || (current ? current.driver !== mutation.driver : !isDefault)) {
      return Effect.fail(
        new ServerSettingsError({
          settingsPath,
          operation: "write-file",
          providerInstanceId: mutation.instanceId,
        }),
      );
    }
  }
  if (
    mutation.operation === "create" &&
    Object.hasOwn(settings.providerInstances, mutation.instanceId)
  ) {
    return Effect.fail(
      new ServerSettingsError({
        settingsPath,
        operation: "create-provider-instance",
        providerInstanceId: mutation.instanceId,
      }),
    );
  }
  return Effect.void;
}

function setProjectMcpServer(
  settings: ServerSettings,
  projectId: ProjectId,
  name: McpServerName,
  server: McpServerProjectOverride | null,
): ServerSettings {
  const entry = settings.projectSettingsOverrides[projectId];
  const { [name]: _replaced, ...others } = entry?.mcpServers ?? {};
  return {
    ...settings,
    projectSettingsOverrides: {
      ...settings.projectSettingsOverrides,
      [projectId]: {
        ...entry,
        mcpServers: server === null ? others : { ...others, [name]: server },
      },
    },
  };
}

type ProjectDefaults = Pick<
  ProjectUpdatePayload,
  "defaultModelSelection" | "defaultThreadEnvMode" | "autoPull" | "scripts"
>;

type ProjectOverrideStatus = "active" | "deleted" | "missing";

function pruneProjectOverrides(
  settings: ServerSettings,
  status: (projectId: ProjectId) => ProjectOverrideStatus,
): ServerSettings {
  const current = settings.projectSettingsOverrides;
  const projectSettingsOverrides = Object.fromEntries(
    Object.entries(current).flatMap(([id, entry]) => {
      const state = status(ProjectId.make(id));
      if (state === "active") return [[id, entry] as const];
      if (state === "deleted" && entry.worktreeCleanup !== undefined) {
        return [[id, { worktreeCleanup: entry.worktreeCleanup, providerInstances: {} }] as const];
      }
      return [];
    }),
  );
  return Equal.equals(current, projectSettingsOverrides)
    ? settings
    : { ...settings, projectSettingsOverrides };
}

function withoutProjectDefaultsReceipts(settings: ServerSettings): ServerSettings {
  if (
    !Object.values(settings.projectSettingsOverrides).some(
      (entry) => "lastProjectDefaultsCommandId" in entry,
    )
  ) {
    return settings;
  }
  return {
    ...settings,
    projectSettingsOverrides: Object.fromEntries(
      Object.entries(settings.projectSettingsOverrides).flatMap(([id, entry]) => {
        if (!("lastProjectDefaultsCommandId" in entry)) return [[id, entry]];
        const { lastProjectDefaultsCommandId: _receipt, ...overrides } = entry;
        return Object.keys(overrides).length === 0 ? [] : [[id, overrides]];
      }),
    ),
  };
}

function prepareProjectDefaults(
  current: ServerSettings,
  projectId: ProjectId,
  commandId: CommandId,
  defaults: ProjectDefaults,
) {
  const stored = current.projectSettingsOverrides[projectId];
  if (
    stored &&
    "lastProjectDefaultsCommandId" in stored &&
    stored.lastProjectDefaultsCommandId === commandId
  ) {
    return undefined;
  }
  const changed: ProjectSettingsOverrides = {
    ...(defaults.defaultModelSelection == null
      ? {}
      : { defaultModelSelection: defaults.defaultModelSelection }),
    ...(defaults.defaultThreadEnvMode == null
      ? {}
      : { defaultThreadEnvMode: defaults.defaultThreadEnvMode }),
    ...(defaults.autoPull === undefined ? {} : { defaultAutoPull: defaults.autoPull }),
    ...(defaults.scripts === undefined ? {} : { defaultProjectScripts: defaults.scripts }),
  };
  const entry = { ...stored, ...changed, lastProjectDefaultsCommandId: commandId };
  if (defaults.defaultModelSelection === null) delete entry.defaultModelSelection;
  if (defaults.defaultThreadEnvMode === null) delete entry.defaultThreadEnvMode;
  return {
    patch: { projectSettingsOverrides: { [projectId]: changed } },
    settings: {
      ...current,
      projectSettingsOverrides: { ...current.projectSettingsOverrides, [projectId]: entry },
    },
  };
}

export class ServerSettingsService extends Context.Service<
  ServerSettingsService,
  {
    readonly start: Effect.Effect<void, ServerSettingsError>;

    readonly ready: Effect.Effect<void, ServerSettingsError>;

    /** The administrator's policy as clients see it; absent when unmanaged. */
    readonly managedPolicy?: ManagedPolicySummary | undefined;

    readonly getSettings: Effect.Effect<ServerSettings, ServerSettingsError>;

    /**
     * Who may create isolated checkouts, read without secrets. A settings file that cannot be read
     * or decoded keeps the last value read, and refuses Weave worktrees ("off") before any was read.
     */
    readonly worktreeProvider: Effect.Effect<WorktreeProvider>;

    // Authorization runs under the write semaphore, against the state being replaced.
    readonly updateSettings: <E = never>(
      patch: ServerSettingsPatch,
      authorize?: (current: ServerSettings) => Effect.Effect<void, E>,
    ) => Effect.Effect<ServerSettings, ServerSettingsError | NoInfer<E>>;

    readonly updateProviderInstance: <E = never>(
      mutation: ProviderInstanceMutation,
      patch?: ServerSettingsPatch,
      authorize?: (current: ServerSettings) => Effect.Effect<void, E>,
      confirmCompactionReplacement?: CompactionReplacementConfirmation,
    ) => Effect.Effect<ServerSettings, ServerSettingsError | NoInfer<E>>;

    readonly updateProjectMcpServer: (
      projectId: ProjectId,
      name: McpServerName,
      server: McpServerProjectOverride | null,
    ) => Effect.Effect<ServerSettings, ServerSettingsError>;

    /** Give a validated project command its settings write while holding the settings write lock. */
    readonly withProjectDefaultsWrite: <A, E>(
      projectId: ProjectId,
      commandId: CommandId,
      defaults: ProjectDefaults,
      commit: (write: Effect.Effect<void, ServerSettingsError>) => Effect.Effect<A, E>,
    ) => Effect.Effect<A, E | ServerSettingsError>;

    /** Release overrides and pending default-write receipts for projects no longer present. */
    readonly pruneProjectSettingsOverrides: (
      status: (projectId: ProjectId) => ProjectOverrideStatus,
    ) => Effect.Effect<void, ServerSettingsError>;

    readonly withSettingsSnapshot: <A, E, R>(
      use: (settings: ServerSettings) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | ServerSettingsError, R>;

    readonly streamChanges: Stream.Stream<ServerSettings>;

    /** Subscribe before reading a snapshot to retain changes before lazy stream startup. */
    readonly subscribeChanges: Effect.Effect<Stream.Stream<ServerSettings>, never, Scope.Scope>;
  }
>()("weave/serverSettings/ServerSettingsService") {
  static readonly layerTest = (
    overrides: DeepPartial<ServerSettings> = {},
    managedPolicy?: ManagedPolicySummary,
  ) => layerTest(overrides, managedPolicy);
}

type CompactionReplacementConfirmation = (
  current: ServerSettings,
  input: ProviderCompactionReplacement,
) => Effect.Effect<string, ServerSettingsError>;

export function validateCompactionReplacement(
  current: ServerSettings,
  input: ProviderCompactionReplacement,
) {
  return ensureProviderInstanceMutationAllowed(
    current,
    { operation: "setCompaction", ...input },
    "compaction",
  );
}

const updateProviderInstanceSettings = Effect.fn("serverSettings.updateProviderInstanceSettings")(
  function* (
    current: ServerSettings,
    mutation: ProviderInstanceMutation,
    patch: ServerSettingsPatch,
    settingsPath: string,
    confirm?: CompactionReplacementConfirmation,
  ) {
    const patched = applySettingsPatchWithCompactionGenerations(current, patch);
    yield* ensureProviderInstanceMutationAllowed(
      mutation.operation === "setCompaction" ? patched : current,
      mutation,
      settingsPath,
    );
    if (
      mutation.operation === "setCompaction" &&
      (mutation.expectedGeneration ?? null) !==
        compactionConnectionGeneration(current, mutation.instanceId)
    ) {
      return yield* new ServerSettingsError({
        settingsPath,
        operation: "stale-compaction-preview",
        providerInstanceId: mutation.instanceId,
      });
    }
    if (mutation.operation === "replaceCompaction") {
      if (
        confirm === undefined ||
        Object.values(patch).some((value) => value !== undefined) ||
        (yield* confirm(current, mutation)) !== mutation.fingerprint
      ) {
        return yield* new ServerSettingsError({
          settingsPath,
          operation: "stale-compaction-preview",
          providerInstanceId: mutation.instanceId,
        });
      }
    }
    return applyProviderInstanceMutation(patched, mutation);
  },
);

const makeTest = Effect.fn("serverSettings.makeTest")(function* (
  overrides: DeepPartial<ServerSettings> = {},
  managedPolicy?: ManagedPolicySummary,
) {
  const { automaticGitFetchInterval, providerHealthRefreshInterval, ...overridesForMerge } =
    overrides;
  const merged = deepMerge(DEFAULT_SERVER_SETTINGS, overridesForMerge);
  const initialSettings = yield* normalizeServerSettings({
    ...merged,
    ...(automaticGitFetchInterval !== undefined
      ? { automaticGitFetchInterval: automaticGitFetchInterval as Duration.Duration }
      : {}),
    ...(providerHealthRefreshInterval !== undefined
      ? { providerHealthRefreshInterval: providerHealthRefreshInterval as Duration.Duration }
      : {}),
  });
  const currentSettingsRef = yield* Ref.make<ServerSettings>(initialSettings);
  const writeSemaphore = yield* Semaphore.make(1);
  const getSettings = Ref.get(currentSettingsRef).pipe(Effect.map(withoutProjectDefaultsReceipts));

  const updateTestSettings = <E>(
    update: (current: ServerSettings) => Effect.Effect<ServerSettings, ServerSettingsError | E>,
  ): Effect.Effect<ServerSettings, ServerSettingsError | E> =>
    writeSemaphore.withPermits(1)(
      Ref.get(currentSettingsRef).pipe(
        Effect.flatMap(update),
        Effect.flatMap(normalizeServerSettings),
        Effect.tap((nextSettings) => Ref.set(currentSettingsRef, nextSettings)),
        Effect.map(withoutProjectDefaultsReceipts),
      ),
    );

  return {
    managedPolicy,
    start: Effect.void,
    ready: Effect.void,
    getSettings,
    worktreeProvider: getSettings.pipe(Effect.map((settings) => settings.worktreeProvider)),
    updateSettings: (patch, authorize) =>
      updateTestSettings((currentSettings) =>
        (authorize?.(currentSettings) ?? Effect.void).pipe(
          Effect.as(applySettingsPatchWithCompactionGenerations(currentSettings, patch)),
        ),
      ),
    updateProviderInstance: (mutation, patch = {}, authorize, confirm) =>
      updateTestSettings((currentSettings) =>
        Effect.gen(function* () {
          yield* authorize?.(currentSettings) ?? Effect.void;
          return yield* updateProviderInstanceSettings(
            currentSettings,
            mutation,
            patch,
            "test settings",
            confirm,
          );
        }),
      ),
    updateProjectMcpServer: (id, name, server) =>
      updateTestSettings((current) =>
        Effect.succeed(setProjectMcpServer(current, id, name, server)),
      ),
    withProjectDefaultsWrite: (id, commandId, defaults, commit) =>
      writeSemaphore.withPermits(1)(
        Effect.gen(function* () {
          const change = prepareProjectDefaults(
            yield* Ref.get(currentSettingsRef),
            id,
            commandId,
            defaults,
          );
          return yield* commit(
            change === undefined
              ? Effect.void
              : normalizeServerSettings(change.settings).pipe(
                  Effect.flatMap((next) => Ref.set(currentSettingsRef, next)),
                ),
          );
        }),
      ),
    pruneProjectSettingsOverrides: (status) =>
      updateTestSettings((current) => Effect.succeed(pruneProjectOverrides(current, status))).pipe(
        Effect.asVoid,
      ),
    withSettingsSnapshot: (use) =>
      writeSemaphore.withPermits(1)(getSettings.pipe(Effect.flatMap(use))),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.succeed(Stream.empty),
  } satisfies ServerSettingsService["Service"];
});

/** Test settings; `managedPolicy` only tells consumers a policy applies, it does not lock values. */
export const layerTest = (
  overrides: DeepPartial<ServerSettings> = {},
  managedPolicy?: ManagedPolicySummary,
) => Layer.effect(ServerSettingsService, makeTest(overrides, managedPolicy));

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
const decodeSettingsFileJsonExit = Schema.decodeUnknownExit(fromLenientJson(Schema.Unknown));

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
const LegacyProviderSettingsJson = fromLenientJson(
  Schema.Struct({
    providers: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    bitbucket: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    github: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  }),
);
const decodeLegacyProviderSettingsJsonExit = Schema.decodeUnknownExit(LegacyProviderSettingsJson);

const LEGACY_BITBUCKET_SECRET_NAMES: Readonly<Record<string, string>> = {
  accessToken: "bitbucket-access-token",
  apiToken: "bitbucket-api-token",
};
const legacyGitHubTokenSecretName = (host: string) =>
  `github-token-${Buffer.from(host.trim().toLowerCase(), "utf8").toString("base64url")}`;

function migrateLegacySourceControlSettings(
  settings: ServerSettings,
  legacy: {
    readonly bitbucket?: Readonly<Record<string, unknown>> | undefined;
    readonly github?: Readonly<Record<string, unknown>> | undefined;
  },
): {
  readonly settings: ServerSettings;
  readonly secretMoves: ReadonlyArray<{ readonly from: string; readonly to: string }>;
} {
  const sourceControlHosts = { ...settings.sourceControlHosts };
  const secretMoves: Array<{ readonly from: string; readonly to: string }> = [];
  if (legacy.bitbucket !== undefined && sourceControlHosts.bitbucket === undefined) {
    sourceControlHosts.bitbucket = legacy.bitbucket;
    for (const [field, from] of Object.entries(LEGACY_BITBUCKET_SECRET_NAMES)) {
      if (legacy.bitbucket[field] !== SECRET_REDACTED) continue;
      secretMoves.push({
        from,
        to: sourceControlHostSecretName({ kind: "bitbucket", field, serverHost: null }),
      });
    }
  }
  if (legacy.github !== undefined && sourceControlHosts.github === undefined) {
    sourceControlHosts.github = legacy.github;
    for (const [serverHost, value] of readSecretFieldValues(legacy.github.tokens)) {
      if (serverHost === null || value !== SECRET_REDACTED) continue;
      secretMoves.push({
        from: legacyGitHubTokenSecretName(serverHost),
        to: sourceControlHostSecretName({ kind: "github", field: "tokens", serverHost }),
      });
    }
  }
  return { settings: { ...settings, sourceControlHosts }, secretMoves };
}

const HISTORY_RESTORED_DRIVERS: ReadonlySet<ProviderDriverKind> = new Set(
  ["cursor", "grok", "opencode"].map((driver) => ProviderDriverKind.make(driver)),
);

function migrateLegacyProviderSettings(
  settings: ServerSettings,
  legacyProviders: Readonly<Record<string, unknown>>,
  providerHistory: ReadonlyArray<{
    readonly providerName: string;
    readonly providerInstanceId: string | null;
  }>,
): ServerSettings {
  const usedProviders = new Set<string>(providerHistory.map(({ providerName }) => providerName));
  const usedProviderInstances = new Set<string>(
    providerHistory.map(
      ({ providerName, providerInstanceId }) => providerInstanceId ?? providerName,
    ),
  );

  const providerInstances: Record<ProviderInstanceId, ProviderInstanceConfig> = {};
  for (const [instanceId, instance] of Object.entries(settings.providerInstances) as Array<
    [ProviderInstanceId, ProviderInstanceConfig]
  >) {
    providerInstances[instanceId] =
      instance.enabled === undefined &&
      HISTORY_RESTORED_DRIVERS.has(instance.driver) &&
      usedProviderInstances.has(instanceId)
        ? { ...instance, enabled: true }
        : instance;
  }

  const legacyEntries = new Map(Object.entries(legacyProviders));
  for (const driver of HISTORY_RESTORED_DRIVERS) {
    if (!legacyEntries.has(driver)) legacyEntries.set(driver, {});
  }
  for (const [kind, blob] of legacyEntries) {
    if (!isProviderDriverKind(kind) || blob === null || typeof blob !== "object") continue;
    if (Array.isArray(blob)) continue;
    const driver = kind;
    const instanceId = defaultInstanceIdForDriver(driver);
    if (Object.hasOwn(providerInstances, instanceId)) continue;

    const { enabled: rawEnabled, ...config } = blob as Record<string, unknown>;
    const explicitEnabled = typeof rawEnabled === "boolean" ? rawEnabled : undefined;
    const enabled =
      explicitEnabled ??
      (HISTORY_RESTORED_DRIVERS.has(driver) && usedProviders.has(driver) ? true : undefined);
    const driverDefault = resolveProviderInstanceEnabled({ driver, config: {} });
    if (Object.keys(config).length === 0 && (enabled === undefined || enabled === driverDefault)) {
      continue;
    }
    providerInstances[instanceId] = {
      driver,
      ...(enabled === undefined ? {} : { enabled }),
      config,
    } satisfies ProviderInstanceConfig;
  }

  return {
    ...settings,
    providerInstances,
  };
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

const decodeProjectScriptsJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(ProjectScript)),
);
const decodeModelSelectionJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.NullOr(ModelSelection)),
);

interface LegacyProjectSettingsRow {
  readonly projectId: string;
  readonly defaultModelSelection: string | null;
  readonly defaultThreadEnvMode: string | null;
  readonly autoPull: number;
  readonly scripts: string;
}

// projectSettingsFolded prevents restarts from undoing later UI resets.
function foldLegacyProjectSettings(
  settings: ServerSettings,
  rows: ReadonlyArray<LegacyProjectSettingsRow>,
): ServerSettings {
  if (settings.projectSettingsFolded) return settings;
  if (
    rows.length === 0 &&
    Object.keys(settings.projectAgentBrowserAccessOverrides).length === 0 &&
    Object.keys(settings.projectAutoPullOverrides).length === 0 &&
    Object.keys(settings.projectScriptOverrides).length === 0
  ) {
    return settings;
  }
  const entries: Record<string, ProjectSettingsOverrides> = {
    ...settings.projectSettingsOverrides,
  };
  const set = <K extends keyof ProjectSettingsOverrides>(
    projectId: string,
    key: K,
    value: ProjectSettingsOverrides[K] | undefined,
  ) => {
    if (value === undefined) return;
    const entry = entries[projectId] ?? {};
    if (Object.hasOwn(entry, key)) return;
    entries[projectId] = { ...entry, [key]: value };
  };
  for (const [projectId, value] of Object.entries(settings.projectAgentBrowserAccessOverrides)) {
    set(projectId, "enableAgentBrowserAccess", value);
  }
  for (const [projectId, value] of Object.entries(settings.projectAutoPullOverrides)) {
    set(projectId, "defaultAutoPull", value);
  }
  // A stored null resets to machine defaults, so the project's aggregate scripts must not resurface.
  const resetScripts = new Set<string>();
  for (const [projectId, value] of Object.entries(settings.projectScriptOverrides)) {
    if (value === null) resetScripts.add(projectId);
    else set(projectId, "defaultProjectScripts", value);
  }
  for (const row of rows) {
    const model = decodeModelSelectionJson(row.defaultModelSelection ?? "null");
    if (Option.isSome(model) && model.value !== null) {
      set(row.projectId, "defaultModelSelection", model.value);
    }
    if (row.defaultThreadEnvMode === "local" || row.defaultThreadEnvMode === "worktree") {
      set(row.projectId, "defaultThreadEnvMode", row.defaultThreadEnvMode);
    }
    if (row.autoPull === 1) set(row.projectId, "defaultAutoPull", true);
    const scripts = decodeProjectScriptsJson(row.scripts);
    if (Option.isSome(scripts) && scripts.value.length > 0 && !resetScripts.has(row.projectId)) {
      set(row.projectId, "defaultProjectScripts", scripts.value);
    }
  }
  const projectSettingsOverrides = Object.fromEntries(
    Object.entries(entries).filter(([, entry]) => Object.keys(entry).length > 0),
  );
  return {
    ...settings,
    projectSettingsOverrides,
    projectSettingsFolded: true,
    ...deriveLegacyProjectOverrides({ projectSettingsOverrides }),
  };
}

// Removable Claude tools added after users could save a tool list. A saved list never offered
// them, so each is folded into it once and left out as the default now is; append new ones here.
const CLAUDE_BUILTIN_TOOLS_TO_FOLD = [
  "AskUserQuestion",
  "PushNotification",
  "CronCreate",
  "CronDelete",
  "CronList",
  "RemoteTrigger",
  "EnterWorktree",
  "ExitWorktree",
  "SendMessage",
  "ListAgents",
];

// `claudeBuiltinToolsFolded` keeps a later choice to give Claude a folded tool back. `listsChanged`
// says whether the file needs a write: the marker alone persists with the next save.
function foldClaudeBuiltinTools(settings: ServerSettings): {
  readonly settings: ServerSettings;
  readonly listsChanged: boolean;
} {
  const pending = CLAUDE_BUILTIN_TOOLS_TO_FOLD.filter(
    (tool) => !settings.claudeBuiltinToolsFolded.includes(tool),
  );
  if (pending.length === 0) return { settings, listsChanged: false };
  let listsChanged = false;
  const providerInstances: Record<string, ProviderInstanceConfig> = {};
  for (const [instanceId, instance] of Object.entries(settings.providerInstances)) {
    const config = instance.config as { readonly omittedBuiltinTools?: unknown } | undefined;
    const saved = config?.omittedBuiltinTools;
    const added = Array.isArray(saved) ? pending.filter((tool) => !saved.includes(tool)) : [];
    if (instance.driver !== "claudeAgent" || !Array.isArray(saved) || added.length === 0) {
      providerInstances[instanceId] = instance;
      continue;
    }
    listsChanged = true;
    providerInstances[instanceId] = {
      ...instance,
      config: { ...config, omittedBuiltinTools: [...saved, ...added] },
    };
  }
  return {
    settings: {
      ...settings,
      providerInstances: providerInstances as ServerSettings["providerInstances"],
      claudeBuiltinToolsFolded: [...settings.claudeBuiltinToolsFolded, ...pending],
    },
    listsChanged,
  };
}

const make = Effect.gen(function* () {
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const sql = yield* SqlClient.SqlClient;
  const {
    settings: managed,
    providers: managedProviders,
    summary: managedPolicy,
  } = yield* ManagedPolicy.ManagedPolicy;
  // Locks are laid over every settings value that leaves this service, never persisted.
  const toEffective = (settings: ServerSettings) =>
    managedProviders.applyLimits(managed.applyLocks(withoutProjectDefaultsReceipts(settings)));
  const writeSemaphore = yield* Semaphore.make(1);
  const cacheKey = "settings" as const;
  const changesPubSub = yield* PubSub.unbounded<ServerSettings>();
  const startedRef = yield* Ref.make(false);
  const startedDeferred = yield* Deferred.make<void, ServerSettingsError>();
  const watcherScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(watcherScope, Exit.void));

  const emitChange = (settings: ServerSettings) =>
    PubSub.publish(changesPubSub, settings).pipe(Effect.asVoid);

  const readConfigExists = fs.exists(settingsPath).pipe(
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "check-exists",
          cause,
        }),
    ),
  );

  const readRawConfig = fs.readFileString(settingsPath).pipe(
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "read-file",
          cause,
        }),
    ),
  );

  // The file before this write, parsed; only read when policy defaults need it.
  const readStoredSettings = Effect.gen(function* () {
    if (!(yield* readConfigExists)) return undefined;
    const parsed = decodeSettingsFileJsonExit(yield* readRawConfig);
    return Exit.isSuccess(parsed) ? parsed.value : undefined;
  });

  const writeSettingsAtomically = Effect.fnUntraced(
    function* (settings: ServerSettings) {
      return yield* writeFileStringAtomically({
        filePath: settingsPath,
        contents: yield* encodeSettingsFile(settings, managed, readStoredSettings),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, pathService),
      );
    },
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "write-file",
          cause,
        }),
    ),
  );

  const moveInlineSettingsSecrets = Effect.fn("serverSettings.moveInlineSettingsSecrets")(
    function* (settings: ServerSettings) {
      const pending: SettingsSecret[] = [];
      mapSettingsSecrets(settings, (secret) => {
        if (
          (secret.kind === "field" || secret.kind === "mcp") &&
          secret.sensitive &&
          !secret.redacted &&
          secret.value.length > 0
        ) {
          pending.push(secret);
        }
        return secret;
      });
      const moved = new Set<string>();
      for (const secret of pending) {
        const stored = yield* secretStore
          .set(secret.secretName, textEncoder.encode(secret.value))
          .pipe(
            Effect.as(true),
            Effect.catch(() =>
              Effect.logWarning("failed to move a settings secret into the secret store").pipe(
                Effect.as(false),
              ),
            ),
          );
        if (stored) moved.add(secret.secretName);
      }
      if (moved.size === 0) return settings;
      return mapSettingsSecrets(settings, (secret) =>
        moved.has(secret.secretName) ? { value: "", redacted: true } : secret,
      );
    },
  );

  let lastKnownWorktreeProvider: WorktreeProvider | null = null;
  const loadSettingsFromDisk = Effect.gen(function* () {
    let settings = managed.defaults;
    let legacyProviders: Readonly<Record<string, unknown>> | undefined;
    let legacySourceControl: Parameters<typeof migrateLegacySourceControlSettings>[1] = {};
    let parseFailure = Option.none<unknown>();

    const settingsFileExists = yield* readConfigExists;
    if (settingsFileExists) {
      const raw = yield* readRawConfig;
      const decoded = decodeSettingsFile(raw, managed);
      const legacySettings = decodeLegacyProviderSettingsJsonExit(raw);
      if (legacySettings._tag === "Success") {
        legacyProviders = legacySettings.value.providers;
        legacySourceControl = {
          bitbucket: legacySettings.value.bitbucket,
          github: legacySettings.value.github,
        };
      }
      if (decoded._tag === "Failure" || legacySettings._tag === "Failure") {
        const failure = decoded._tag === "Failure" ? decoded : legacySettings;
        // The file may hold an opt-out we can no longer read; never resume threads on a guess.
        settings = {
          ...managed.defaults,
          continueThreadsAfterServerUpdate: false,
          // Nor create Weave worktrees on a guess when the file may forbid them.
          worktreeProvider: lastKnownWorktreeProvider ?? "off",
        };
        if (failure._tag === "Failure") {
          parseFailure = Option.some(Cause.squash(failure.cause));
          yield* Effect.logWarning("failed to parse settings.json, using defaults", {
            path: settingsPath,
            issues: Cause.pretty(failure.cause),
            cause: failure.cause,
          });
        }
      } else {
        settings = decoded.value.settings;
      }
    }
    // Worktree cleanup starts on only where nothing was ever used. Without a settings file, saved
    // projects or threads mean an older installation, whose cleanup was off.
    if (
      !settingsFileExists &&
      worktreeCleanupDays(resolveWorktreeCleanup(settings, null)) === null
    ) {
      const [used] = yield* sql<{ readonly used: number }>`
        SELECT EXISTS (SELECT 1 FROM projection_projects)
          OR EXISTS (SELECT 1 FROM orchestration_v2_projection_threads) AS used
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(
          (cause) =>
            new ServerSettingsError({ settingsPath, operation: "read-project-settings", cause }),
        ),
      );
      if (used?.used === 0)
        settings = {
          ...settings,
          storageCleanup: {
            ...settings.storageCleanup,
            ...worktreeCleanupRules(MINIMUM_SETTLED_WORKTREE_DAYS),
          },
        };
    }
    lastKnownWorktreeProvider = settings.worktreeProvider;
    // Settings saved by a server that kept the mode in `compactIdleThreads` move
    // it to `idleCompaction`, so that switch goes to clients as a boolean. The
    // defaults gain the field too, which tells clients this server reads modes.
    settings = withIdleCompaction(settings, globalIdleCompaction(settings));

    // A file that failed to decode must stay on disk for the user to repair.
    const settingsFileTrusted = Option.isNone(parseFailure);
    const providerHistory = yield* sql<{
      readonly providerName: string;
      readonly providerInstanceId: string | null;
    }>`
      SELECT DISTINCT
        provider_name AS "providerName",
        provider_instance_id AS "providerInstanceId"
      FROM projection_thread_sessions
      WHERE provider_name IN ('cursor', 'grok', 'opencode')
      UNION
      SELECT DISTINCT
        provider_name AS "providerName",
        provider_instance_id AS "providerInstanceId"
      FROM provider_session_runtime
      WHERE provider_name IN ('cursor', 'grok', 'opencode')
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(
        (cause) =>
          new ServerSettingsError({
            settingsPath,
            operation: "read-provider-history",
            cause,
          }),
      ),
    );

    const legacyProjectRows =
      settings.projectSettingsFolded || !settingsFileTrusted
        ? []
        : yield* sql<LegacyProjectSettingsRow>`
          SELECT
            project_id AS "projectId",
            default_model_selection_json AS "defaultModelSelection",
            default_thread_env_mode AS "defaultThreadEnvMode",
            auto_pull AS "autoPull",
            scripts_json AS "scripts"
          FROM projection_projects
          WHERE deleted_at IS NULL
        `.pipe(
            NodeSqliteClient.readOnly,
            Effect.mapError(
              (cause) =>
                new ServerSettingsError({
                  settingsPath,
                  operation: "read-project-settings",
                  cause,
                }),
            ),
          );

    const loaded = foldProviderInstanceEnabledFlags(
      legacyProviders === undefined
        ? settings
        : migrateLegacyProviderSettings(settings, legacyProviders, providerHistory),
    );
    const claudeFold = settingsFileTrusted
      ? foldClaudeBuiltinTools(loaded)
      : { settings: loaded, listsChanged: false };
    const folded = settingsFileTrusted
      ? foldLegacyProjectSettings(claudeFold.settings, legacyProjectRows)
      : loaded;
    // Remove retired keys only after copying secrets and writing the new file; failures retry on next load.
    const legacySecretsCopied = yield* Effect.forEach(
      settingsFileTrusted
        ? migrateLegacySourceControlSettings(folded, legacySourceControl).secretMoves
        : [],
      (move) =>
        secretStore.get(move.from).pipe(
          Effect.flatMap((secret) =>
            Option.isNone(secret) ? Effect.void : secretStore.set(move.to, secret.value),
          ),
          Effect.as(true),
          Effect.catch(() =>
            Effect.logWarning("failed to copy a source control secret to its new name", {
              secretName: move.to,
            }).pipe(Effect.as(false)),
          ),
        ),
    ).pipe(Effect.map((copied) => copied.every(Boolean)));
    const hasLegacySourceControl =
      settingsFileTrusted &&
      legacySecretsCopied &&
      (legacySourceControl.bitbucket !== undefined || legacySourceControl.github !== undefined);
    const sourceControlMigration = hasLegacySourceControl
      ? migrateLegacySourceControlSettings(folded, legacySourceControl)
      : { settings: folded, secretMoves: [] };
    const migrated = settingsFileTrusted
      ? yield* moveInlineSettingsSecrets(sourceControlMigration.settings)
      : folded;
    if (
      migrated !== claudeFold.settings ||
      claudeFold.listsChanged ||
      (settingsFileTrusted && legacyProviders !== undefined) ||
      hasLegacySourceControl
    ) {
      yield* writeSettingsAtomically(migrated);
      for (const move of sourceControlMigration.secretMoves) {
        yield* secretStore.remove(move.from).pipe(Effect.ignore);
      }
    }
    return { settings: migrated, parseFailure };
  });

  const settingsCache = yield* Cache.makeWith((_key: typeof cacheKey) => loadSettingsFromDisk, {
    capacity: 1,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
  });

  const getSettingsFromCache = Cache.get(settingsCache, cacheKey).pipe(
    Effect.map((loaded) => loaded.settings),
  );
  const reloadSettings = Cache.invalidate(settingsCache, cacheKey).pipe(
    Effect.andThen(Cache.get(settingsCache, cacheKey)),
  );

  const materializeSettingsSecrets = Effect.fn("serverSettings.materializeSettingsSecrets")(
    function* (settings: ServerSettings): Effect.fn.Return<ServerSettings, ServerSettingsError> {
      const storedSecrets = new Map<string, string>();
      const pending = new Map<string, SettingsSecret>();
      mapSettingsSecrets(settings, (secret) => {
        if (secret.sensitive && secret.redacted) pending.set(secret.secretName, secret);
        return secret;
      });
      for (const secret of pending.values()) {
        const value = yield* secretStore.get(secret.secretName).pipe(
          Effect.mapError(
            (cause) =>
              new ServerSettingsError({
                settingsPath,
                operation: "read-secret",
                providerInstanceId: secret.providerInstanceId,
                environmentVariable: secret.environmentVariable,
                cause,
              }),
          ),
        );
        storedSecrets.set(
          secret.secretName,
          Option.isSome(value) ? textDecoder.decode(value.value) : "",
        );
      }
      return mapSettingsSecrets(settings, (secret) => ({
        value:
          secret.sensitive && secret.redacted
            ? (storedSecrets.get(secret.secretName) ?? "")
            : secret.value,
        redacted: secret.sensitive && secret.kind !== "field" && secret.redacted,
      }));
    },
  );

  // Background sweeps read settings every few seconds; reading secret files each time is wasted.
  // Every secret write rewrites the settings file, so a new cached object implies fresh secrets.
  // A read that overlaps a secret write may see files a rollback then restores, so it is not kept.
  let materialized: { readonly source: ServerSettings; readonly value: ServerSettings } | null =
    null;
  let secretWriteGeneration = 0;
  const invalidateMaterialized = Effect.sync(() => {
    secretWriteGeneration++;
    materialized = null;
  });
  const getMaterializedSettings = getSettingsFromCache.pipe(
    Effect.flatMap((source) => {
      if (materialized?.source === source) return Effect.succeed(materialized.value);
      const generation = secretWriteGeneration;
      return materializeSettingsSecrets(source).pipe(
        Effect.map(toEffective),
        Effect.tap((value) =>
          Effect.sync(() => {
            if (generation === secretWriteGeneration) materialized = { source, value };
          }),
        ),
      );
    }),
  );

  const materializeChanges = (changes: Stream.Stream<ServerSettings>) =>
    changes.pipe(
      Stream.mapEffect((settings) =>
        materializeSettingsSecrets(settings).pipe(
          Effect.catch((error: ServerSettingsError) =>
            Effect.logWarning("failed to materialize settings secrets", {
              operation: error.operation,
              providerInstanceId: error.providerInstanceId,
              environmentVariable: error.environmentVariable,
              cause: error.cause,
            }).pipe(Effect.as(settings)),
          ),
        ),
      ),
      Stream.map(toEffective),
    );

  type SecretChange = {
    readonly secretName: string;
    readonly providerInstanceId?: string;
    readonly environmentVariable?: string;
  } & (
    | { readonly kind: "write"; readonly value: Uint8Array }
    | { readonly kind: "remove"; readonly operation: "remove-secret" | "remove-stale-secret" }
  );

  const persistSettingsSecrets = (
    current: ServerSettings,
    materializedCurrent: ServerSettings,
    next: ServerSettings,
  ) =>
    Effect.sync(() => {
      // Only sensitive rows own a stored secret; a plain duplicate must not hide one from cleanup.
      const previous = new Map<string, SettingsSecret>();
      const inlineValues = new Map<string, string>();
      mapSettingsSecrets(current, (secret) => {
        if (!secret.sensitive) return secret;
        previous.set(secret.secretName, secret);
        if (!secret.redacted && secret.value.length > 0) {
          inlineValues.set(secret.secretName, secret.value);
        }
        return secret;
      });
      const materializedPrevious = new Map<string, SettingsSecret>();
      mapSettingsSecrets(materializedCurrent, (secret) => {
        materializedPrevious.set(secret.secretName, secret);
        return secret;
      });
      const changes: SecretChange[] = [];
      const nextSecretNames = new Set<string>();
      const keptSecretNames = new Set<string>();
      const writtenSecretNames = new Set<string>();
      const inlineWrites = new Map<string, SecretChange>();
      const settings = mapSettingsSecrets(next, (secret) => {
        const metadata = {
          secretName: secret.secretName,
          ...(secret.providerInstanceId !== undefined
            ? { providerInstanceId: secret.providerInstanceId }
            : {}),
          ...(secret.environmentVariable !== undefined
            ? { environmentVariable: secret.environmentVariable }
            : {}),
        };
        if (!secret.sensitive) {
          changes.push({ ...metadata, kind: "remove", operation: "remove-secret" });
          return { value: secret.value, redacted: false };
        }
        const sourceName = secret.sourceSecretName;
        if (secret.redacted && sourceName !== undefined && sourceName !== secret.secretName) {
          const value = materializedPrevious.get(sourceName)?.value;
          if (value) {
            nextSecretNames.add(secret.secretName);
            writtenSecretNames.add(secret.secretName);
            changes.push({ ...metadata, kind: "write", value: textEncoder.encode(value) });
            return { value: "", redacted: true };
          }
          changes.push({ ...metadata, kind: "remove", operation: "remove-secret" });
          return { value: "", redacted: false };
        }
        if (secret.redacted) {
          keptSecretNames.add(secret.secretName);
          nextSecretNames.add(secret.secretName);
          const inlineValue = inlineValues.get(secret.secretName);
          if (inlineValue !== undefined) {
            inlineWrites.set(secret.secretName, {
              ...metadata,
              kind: "write",
              value: textEncoder.encode(inlineValue),
            });
          }
          return { value: "", redacted: true };
        }
        if (secret.value.length === 0) {
          changes.push({ ...metadata, kind: "remove", operation: "remove-secret" });
          return { value: "", redacted: false };
        }
        nextSecretNames.add(secret.secretName);
        writtenSecretNames.add(secret.secretName);
        changes.push({ ...metadata, kind: "write", value: textEncoder.encode(secret.value) });
        return { value: "", redacted: true };
      });
      // A legacy inline value only moves to the store when no row in this save replaces it.
      for (const [secretName, change] of inlineWrites) {
        if (!writtenSecretNames.has(secretName)) changes.push(change);
      }
      for (const secret of previous.values()) {
        if (nextSecretNames.has(secret.secretName)) continue;
        if (changes.some((change) => change.secretName === secret.secretName)) continue;
        changes.push({
          kind: "remove",
          secretName: secret.secretName,
          operation: "remove-stale-secret",
          ...(secret.providerInstanceId !== undefined
            ? { providerInstanceId: secret.providerInstanceId }
            : {}),
          ...(secret.environmentVariable !== undefined
            ? { environmentVariable: secret.environmentVariable }
            : {}),
        });
      }
      return {
        settings,
        // A redacted row still claims its stored secret, so a duplicate row must not remove it.
        changes: changes.filter(
          (change) => change.kind === "write" || !keptSecretNames.has(change.secretName),
        ),
      };
    });

  const rollbackSettingsSecretWrites = (
    writes: ReadonlyArray<{
      readonly secretName: string;
      readonly previousValue: Option.Option<Uint8Array>;
      readonly providerInstanceId?: string;
      readonly environmentVariable?: string;
    }>,
  ) =>
    Effect.forEach(
      writes.toReversed(),
      (write) =>
        (Option.isSome(write.previousValue)
          ? secretStore.set(write.secretName, write.previousValue.value)
          : secretStore.remove(write.secretName)
        ).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("failed to roll back settings secret", {
              providerInstanceId: write.providerInstanceId,
              environmentVariable: write.environmentVariable,
              cause,
            }),
          ),
        ),
      { discard: true },
    );

  const applySettingsSecretChanges = (changes: ReadonlyArray<SecretChange>) => {
    const applied: Array<{
      readonly secretName: string;
      readonly previousValue: Option.Option<Uint8Array>;
      readonly providerInstanceId?: string;
      readonly environmentVariable?: string;
    }> = [];
    const rollback = Effect.suspend(() => rollbackSettingsSecretWrites(applied));
    return Effect.forEach(
      changes,
      (change) =>
        Effect.gen(function* () {
          const previousValue = yield* secretStore.get(change.secretName).pipe(
            Effect.mapError(
              (cause) =>
                new ServerSettingsError({
                  settingsPath,
                  operation: "read-secret",
                  providerInstanceId: change.providerInstanceId,
                  environmentVariable: change.environmentVariable,
                  cause,
                }),
            ),
          );
          // A store operation may mutate before reporting an error (for example chmod after rename).
          applied.push({ ...change, previousValue });
          yield* (
            change.kind === "write"
              ? secretStore.set(change.secretName, change.value)
              : secretStore.remove(change.secretName)
          ).pipe(
            Effect.mapError(
              (cause) =>
                new ServerSettingsError({
                  settingsPath,
                  operation: change.kind === "write" ? "write-secret" : change.operation,
                  providerInstanceId: change.providerInstanceId,
                  environmentVariable: change.environmentVariable,
                  cause,
                }),
            ),
          );
        }),
      { discard: true },
    ).pipe(
      Effect.tapError(() => rollback),
      Effect.as(rollback),
    );
  };

  const persistSettingsUpdate = Effect.fn("ServerSettings.persistSettingsUpdate")(function* <E>(
    patch: ServerSettingsPatch,
    update: (current: ServerSettings) => Effect.Effect<ServerSettings, ServerSettingsError | E>,
    load = reloadSettings,
  ) {
    const { settings: current, parseFailure } = yield* load;
    if (Option.isSome(parseFailure)) {
      return yield* new ServerSettingsError({
        settingsPath,
        operation: "read-file",
        cause: parseFailure.value,
      });
    }
    const proposed = yield* update(current);
    if (proposed === current) return yield* getMaterializedSettings;
    const observability = yield* Effect.try({
      try: () =>
        mapObservabilityUrls(proposed.observability, (url, key) =>
          restoreCollectorUrl(current.observability[key], url),
        ),
      catch: (cause) => new ServerSettingsError({ settingsPath, operation: "normalize", cause }),
    });
    const updated = { ...proposed, observability };
    // Vet before secrets: a variable the policy hides from clients is not one they removed.
    const vetted = managed.vetWrite(current, yield* normalizeServerSettings(updated), patch);
    if (vetted._tag === "Locked") {
      return yield* new ServerSettingsError({
        settingsPath,
        operation: "write-managed-setting",
        managedSetting: vetted.path,
        managedBy: managedPolicy?.organization,
      });
    }
    const vettedProviders = managedProviders.vetWrite(current, vetted.settings);
    if (vettedProviders._tag === "Locked") {
      return yield* new ServerSettingsError({
        settingsPath,
        operation: "write-managed-setting",
        managedSetting: vettedProviders.path,
        managedBy: managedPolicy?.organization,
      });
    }
    if (vettedProviders._tag === "Disallowed") {
      return yield* new ServerSettingsError({
        settingsPath,
        operation: "use-disallowed-provider",
        providerInstanceId: vettedProviders.instanceId,
        providerLabel: vettedProviders.label,
        managedBy: managedPolicy?.organization,
      });
    }
    // After vetting, which can keep stored variables a policy hides from clients.
    const persisted = yield* persistSettingsSecrets(
      current,
      yield* materializeSettingsSecrets(current),
      withoutRemovedSecretProviderReferences(current, vettedProviders.settings),
    );
    const next = yield* normalizeServerSettings(persisted.settings);
    const materializedNext = yield* Effect.uninterruptibleMask(() =>
      Effect.gen(function* () {
        yield* invalidateMaterialized;
        const rollbackSecretChanges = yield* applySettingsSecretChanges(persisted.changes);
        const materializedExit = yield* Effect.exit(materializeSettingsSecrets(next));
        if (Exit.isFailure(materializedExit)) {
          yield* rollbackSecretChanges;
          return yield* Effect.failCause(materializedExit.cause);
        }
        const writeExit = yield* Effect.exit(writeSettingsAtomically(next));
        if (Exit.isFailure(writeExit)) {
          yield* rollbackSecretChanges;
          return yield* Effect.failCause(writeExit.cause);
        }
        return materializedExit.value;
      }).pipe(Effect.ensuring(invalidateMaterialized)),
    );
    yield* Cache.set(settingsCache, cacheKey, { settings: next, parseFailure: Option.none() });
    lastKnownWorktreeProvider = next.worktreeProvider;
    const resolved = toEffective(materializedNext);
    materialized = { source: next, value: resolved };
    yield* emitChange(next);
    return resolved;
  });

  const updateAndPersistSettings = <E>(
    patch: ServerSettingsPatch,
    update: (current: ServerSettings) => Effect.Effect<ServerSettings, ServerSettingsError | E>,
  ) => writeSemaphore.withPermits(1)(persistSettingsUpdate(patch, update));

  const withSettingsSnapshot: ServerSettingsService["Service"]["withSettingsSnapshot"] = (use) =>
    writeSemaphore.withPermits(1)(getMaterializedSettings.pipe(Effect.flatMap(use)));

  const revalidateAndEmit = writeSemaphore.withPermits(1)(
    Effect.gen(function* () {
      const { settings } = yield* reloadSettings;
      yield* emitChange(settings);
    }),
  );

  const watchFileChanges = (filePath: string) => {
    const directory = pathService.dirname(filePath);
    const fileName = pathService.basename(filePath);
    const resolvedFilePath = pathService.resolve(filePath);
    return fs
      .watch(directory)
      .pipe(
        Stream.filter(
          (event) =>
            event.path === fileName ||
            event.path === filePath ||
            pathService.resolve(directory, event.path) === resolvedFilePath,
        ),
      );
  };

  const startWatcher = Effect.gen(function* () {
    const settingsDir = pathService.dirname(settingsPath);

    yield* fs.makeDirectory(settingsDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new ServerSettingsError({
            settingsPath,
            operation: "prepare-directory",
            cause,
          }),
      ),
    );

    const revalidateAndEmitSafely = revalidateAndEmit.pipe(Effect.ignoreCause({ log: true }));

    // Watch symlink targets' directories for rewrites; re-resolve link changes to follow repointing.
    const watchLinkTarget = Effect.gen(function* () {
      const linkTargetPath = yield* resolveSymlinkTarget(settingsPath).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, pathService),
      );
      if (linkTargetPath === pathService.resolve(settingsPath)) {
        return Option.none<string>();
      }
      yield* fs
        .makeDirectory(pathService.dirname(linkTargetPath), { recursive: true })
        .pipe(Effect.ignore({ log: true }));
      return Option.some(linkTargetPath);
    }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

    const initialLinkTarget = yield* watchLinkTarget;
    const linkTargetEvents = Stream.make(initialLinkTarget).pipe(
      Stream.concat(watchFileChanges(settingsPath).pipe(Stream.mapEffect(() => watchLinkTarget))),
      Stream.changes,
      Stream.switchMap(
        Option.match({
          onNone: () => Stream.empty,
          onSome: (linkTargetPath) =>
            watchFileChanges(linkTargetPath).pipe(Stream.ignore({ log: true })),
        }),
      ),
    );

    // Saves emit multiple events; fs.watch may fire before content is flushed.
    const debouncedSettingsEvents = Stream.merge(
      watchFileChanges(settingsPath),
      linkTargetEvents,
    ).pipe(Stream.debounce(Duration.millis(100)));

    yield* Stream.runForEach(debouncedSettingsEvents, () => revalidateAndEmitSafely).pipe(
      Effect.ignoreCause({ log: true }),
      Effect.forkIn(watcherScope),
      Effect.asVoid,
    );
  });

  const start = Effect.gen(function* () {
    const shouldStart = yield* Ref.modify(startedRef, (started) => [!started, true]);
    if (!shouldStart) {
      return yield* Deferred.await(startedDeferred);
    }

    const startup = Effect.gen(function* () {
      yield* startWatcher;
      yield* reloadSettings;
    });

    const startupExit = yield* Effect.exit(startup);
    if (startupExit._tag === "Failure") {
      yield* Deferred.failCause(startedDeferred, startupExit.cause).pipe(Effect.orDie);
      return yield* Effect.failCause(startupExit.cause);
    }

    yield* Deferred.succeed(startedDeferred, undefined).pipe(Effect.orDie);
  });

  return {
    managedPolicy,
    start,
    ready: Deferred.await(startedDeferred),
    getSettings: getMaterializedSettings,
    worktreeProvider: getSettingsFromCache.pipe(
      Effect.map((settings) => settings.worktreeProvider),
      Effect.orElseSucceed((): WorktreeProvider => lastKnownWorktreeProvider ?? "off"),
    ),
    updateSettings: (patch, authorize) =>
      updateAndPersistSettings(patch, (current) =>
        ensureSecretProviderWritesAllowed(patch, settingsPath).pipe(
          Effect.andThen(authorize?.(current) ?? Effect.void),
          Effect.as(applySettingsPatchWithCompactionGenerations(current, patch)),
        ),
      ),
    updateProviderInstance: (mutation, patch = {}, authorize, confirm) =>
      updateAndPersistSettings(patch, (current) =>
        Effect.gen(function* () {
          yield* ensureSecretProviderWritesAllowed(patch, settingsPath);
          yield* authorize?.(current) ?? Effect.void;
          return yield* updateProviderInstanceSettings(
            current,
            mutation,
            patch,
            settingsPath,
            confirm,
          );
        }),
      ),
    updateProjectMcpServer: (id, name, server) =>
      updateAndPersistSettings({}, (current) =>
        Effect.succeed(setProjectMcpServer(current, id, name, server)),
      ),
    withProjectDefaultsWrite: (id, commandId, defaults, commit) =>
      writeSemaphore.withPermits(1)(
        Effect.gen(function* () {
          // Loading settings can read SQLite. Take the settings lock and read first.
          const loaded = yield* reloadSettings;
          const change = prepareProjectDefaults(loaded.settings, id, commandId, defaults);
          return yield* commit(
            change === undefined
              ? Effect.void
              : persistSettingsUpdate(
                  change.patch,
                  () => Effect.succeed(change.settings),
                  Effect.succeed(loaded),
                ).pipe(Effect.asVoid),
          );
        }),
      ),
    pruneProjectSettingsOverrides: (status) =>
      updateAndPersistSettings({}, (current) =>
        Effect.succeed(pruneProjectOverrides(current, status)),
      ).pipe(Effect.asVoid),
    withSettingsSnapshot,
    get streamChanges() {
      return materializeChanges(Stream.fromPubSub(changesPubSub));
    },
    get subscribeChanges() {
      return PubSub.subscribe(changesPubSub).pipe(
        Effect.map((subscription) => materializeChanges(Stream.fromSubscription(subscription))),
      );
    },
  } satisfies ServerSettingsService["Service"];
});

export const layer = Layer.effect(ServerSettingsService, make);
