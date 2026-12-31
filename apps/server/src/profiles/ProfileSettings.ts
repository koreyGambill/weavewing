import {
  globalIdleCompaction,
  PROFILE_SERVER_SETTING_KEYS,
  type ProfileId,
  type ProviderInstanceId,
  type ProfilesUpdateInput,
  type ServerSettings,
  ServerSettingsError,
  type ServerSettingsPatch,
  splitServerSettingsPatch,
  type ThreadId,
  withIdleCompaction,
} from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import { writeFileStringAtomically } from "@weave/shared/atomicWrite";
import { applyServerSettingsPatch } from "@weave/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as Struct from "effect/Struct";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import type { ServerSettingsService } from "../serverSettings.ts";
import {
  decodeSettingsFile,
  encodeSettingsFile,
  normalizeServerSettings,
} from "../settingsFile.ts";
import { isServerWork } from "./callerHome.ts";
import { agentHome, askedHome } from "./homes.ts";
import { OpenProfile } from "./openProfile.ts";
import { profileFileName } from "./profileFiles.ts";

/**
 * Each profile's settings. The first profile's are in `settings.json`, with the computer's. A
 * further profile has a file of its own that holds only what differs from the defaults.
 *
 * A file that is damaged or missing is an error, never the defaults: those let agents do more than
 * the user may have allowed. What was read before stays in force until the server restarts.
 */
export interface ProfileSettings {
  /** What applies to a thread's work. A thread that is not stored is an error. */
  readonly settingsOfThread: (id: ThreadId) => Effect.Effect<ServerSettings, ServerSettingsError>;
  /** The same for work with a home of its own, which is undefined for the first profile. */
  readonly settingsOfHome: (work: {
    readonly homeProfileId: ProfileId | undefined;
  }) => Effect.Effect<ServerSettings, ServerSettingsError>;
  /**
   * What applies to whoever asks: an agent's own profile, or the one open in the user's window. The
   * server's own work has none, so it asks by thread, by home or for every profile.
   */
  readonly settingsOfCaller: Effect.Effect<ServerSettings, ServerSettingsError>;
  /** The home of whoever asks, for work that starts a thread: its settings are those of its home. */
  readonly homeOfCaller: Effect.Effect<ProfileId | undefined, ServerSettingsError>;
  /** Every profile's, for work that goes through all threads. Leaves out one that cannot be read. */
  readonly settingsOfEveryProfile: Effect.Effect<
    ReadonlyArray<{
      readonly homeProfileId: ProfileId | undefined;
      readonly settings: ServerSettings;
    }>,
    ServerSettingsError
  >;
  /**
   * The settings of any thread, for work that goes through many of them. Undefined where the
   * profile's settings cannot be read: such a thread is left alone.
   */
  readonly settingsByThread: Effect.Effect<
    (id: ThreadId) => ServerSettings | undefined,
    ServerSettingsError
  >;
  /** Changes the settings of whoever asks; see `settingsOfCaller`. */
  readonly updateSettingsOfCaller: (
    patch: ServerSettingsPatch,
  ) => Effect.Effect<ServerSettings, ServerSettingsError>;
  /** Changes the profile's own settings, and the computer's where the patch names those. */
  readonly updateProfileSettings: <E = never>(
    id: ProfileId,
    patch: ServerSettingsPatch,
    authorize?: (current: ServerSettings) => Effect.Effect<void, E>,
  ) => Effect.Effect<ServerSettings, ServerSettingsError | NoInfer<E>>;
  /**
   * Makes sign-ins that are about to be added the caller's alone: every other profile stops offering
   * them first, so an addition that fails halfway shows nobody an account they didn't add.
   */
  readonly offerOnlyToCaller: (
    ids: ReadonlyArray<ProviderInstanceId>,
  ) => Effect.Effect<void, ServerSettingsError>;
  /** Writes the file of a profile that is being made. */
  readonly createProfileSettings: (
    id: ProfileId,
    from: Extract<ProfilesUpdateInput, { readonly _tag: "create" }>["settings"],
  ) => Effect.Effect<void, ServerSettingsError>;
  /** Sends open apps the settings of every profile, once a new one is stored. */
  readonly announceProfileSettings: Effect.Effect<void>;
  /** Whether a file for this profile is there, also from a profile that is gone. */
  readonly hasProfileSettings: (id: ProfileId) => Effect.Effect<boolean, ServerSettingsError>;
}

/** The profile's part of the settings service for tests in which there is one profile. */
export const oneProfileSettings = (
  getSettings: Effect.Effect<ServerSettings, ServerSettingsError>,
  updateSettings: ProfileSettings["updateSettingsOfCaller"] = () =>
    Effect.die("These test settings are only read."),
): ProfileSettings => ({
  settingsOfThread: () => getSettings,
  settingsOfHome: () => getSettings,
  settingsOfCaller: getSettings,
  homeOfCaller: Effect.undefined,
  settingsOfEveryProfile: Effect.map(getSettings, (settings) => [
    { homeProfileId: undefined, settings },
  ]),
  settingsByThread: Effect.map(getSettings, (settings) => () => settings),
  updateSettingsOfCaller: updateSettings,
  updateProfileSettings: () => Effect.die("These test settings have one profile."),
  offerOnlyToCaller: () => Effect.void,
  createProfileSettings: () => Effect.die("These test settings have one profile."),
  announceProfileSettings: Effect.void,
  hasProfileSettings: () => Effect.succeed(false),
});

// `compactIdleThreads` says the same as `idleCompaction` to older apps.
const OWN_KEYS = [...PROFILE_SERVER_SETTING_KEYS, "compactIdleThreads"] as const;

/** `computer` is `settings.json`: the first profile's settings and the computer's. */
export const makeProfileSettings = Effect.fnUntraced(function* (computer: {
  readonly getSettings: Effect.Effect<ServerSettings, ServerSettingsError>;
  readonly updateSettings: ServerSettingsService["Service"]["updateSettings"];
  /** Tells who follows the settings that a profile\'s own have changed. */
  readonly changed: Effect.Effect<void>;
}) {
  const { settingsPath, stateDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const { settings: managed, providers, summary } = yield* ManagedPolicy.ManagedPolicy;
  const oneAtATime = yield* Semaphore.make(1);
  /** Each further profile's own settings, with the defaults in place of the computer's. */
  const known = new Map<ProfileId, ServerSettings>();

  const fileOf = (id: ProfileId) =>
    path.join(stateDir, "profile-settings", `${profileFileName(id)}.json`);
  const failed =
    (settingsPath: string, operation: ServerSettingsError["operation"]) => (cause: unknown) =>
      new ServerSettingsError({ settingsPath, operation, cause });

  const ownOf = (settings: ServerSettings): ServerSettings => ({
    ...managed.defaults,
    ...Struct.pick(withIdleCompaction(settings, globalIdleCompaction(settings)), OWN_KEYS),
  });
  /** The first profile's own settings go first, or one that is absent here would show through. */
  const combine = (shared: ServerSettings, own: ServerSettings): ServerSettings => ({
    ...(Struct.omit(shared, OWN_KEYS) as ServerSettings),
    ...Struct.pick(own, OWN_KEYS),
  });

  const read = Effect.fn("ProfileSettings.read")(function* (file: string) {
    const raw = yield* fs.readFileString(file).pipe(Effect.mapError(failed(file, "read-file")));
    const { settings, stored } = yield* decodeSettingsFile(raw, managed).pipe(
      Effect.mapError(failed(file, "read-file")),
    );
    return { own: ownOf(settings), stored };
  });

  const write = Effect.fn("ProfileSettings.write")(function* (
    id: ProfileId,
    own: ServerSettings,
    stored: unknown,
  ) {
    const file = fileOf(id);
    yield* encodeSettingsFile(own, managed, Effect.succeed(stored)).pipe(
      Effect.flatMap((contents) => writeFileStringAtomically({ filePath: file, contents })),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(failed(file, "write-file")),
    );
    known.set(id, own);
  });

  const isFirst = Effect.fn("ProfileSettings.isFirst")(function* (id: ProfileId) {
    const [row] = yield* sql<{ readonly is_first: number }>`
      SELECT is_first FROM profiles WHERE profile_id = ${id}
    `.pipe(Effect.mapError(failed(fileOf(id), "find-profile")));
    if (row === undefined)
      return yield* new ServerSettingsError({
        settingsPath: fileOf(id),
        operation: "find-profile",
      });
    return row.is_first === 1;
  });

  const effective = (shared: ServerSettings, own: ServerSettings) =>
    providers.applyLimits(managed.applyLocks(combine(shared, own)));

  const get = Effect.fn("ProfileSettings.get")(function* (id: ProfileId) {
    const shared = yield* computer.getSettings;
    if (yield* isFirst(id)) return shared;
    const own = known.get(id) ?? (yield* read(fileOf(id))).own;
    known.set(id, own);
    return effective(shared, own);
  });

  const forHome: ProfileSettings["settingsOfHome"] = ({ homeProfileId }) =>
    homeProfileId === undefined ? computer.getSettings : get(homeProfileId);

  const forThread: ProfileSettings["settingsOfThread"] = Effect.fn("ProfileSettings.forThread")(
    function* (id) {
      const [row] = yield* sql<{ readonly found: number | null; readonly home: ProfileId | null }>`
        SELECT (SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = ${id}) AS found,
          (SELECT json_extract(payload_json, '$.homeProfileId')
            FROM orchestration_v2_projection_threads WHERE thread_id = ${id}) AS home
        WHERE EXISTS (SELECT 1 FROM profiles)
      `.pipe(NodeSqliteClient.readOnly, Effect.mapError(failed(settingsPath, "find-profile")));
      // With one profile there is nothing to look up, and nothing that could fail.
      if (row === undefined) return yield* computer.getSettings;
      if (row.found === null)
        return yield* new ServerSettingsError({ settingsPath, operation: "find-profile" });
      return yield* forHome({ homeProfileId: row.home ?? undefined });
    },
  );

  const furtherProfiles = sql<{ readonly id: ProfileId }>`
    SELECT profile_id AS id FROM profiles WHERE is_first = 0
  `.pipe(NodeSqliteClient.readOnly, Effect.mapError(failed(settingsPath, "find-profile")));

  const homeOfCaller = Effect.gen(function* () {
    if ((yield* furtherProfiles).length === 0) return undefined;
    if (yield* isServerWork)
      return yield* new ServerSettingsError({ settingsPath, operation: "find-profile" });
    const home = yield* agentHome(sql).pipe(Effect.mapError(failed(settingsPath, "find-profile")));
    if (home !== undefined) return home.homeProfileId;
    return yield* askedHome(sql, yield* OpenProfile).pipe(
      Effect.mapError(failed(settingsPath, "find-profile")),
    );
  }).pipe(Effect.withSpan("ProfileSettings.homeOfCaller"));
  const settingsOfCaller = Effect.flatMap(homeOfCaller, (homeProfileId) =>
    forHome({ homeProfileId }),
  );

  const settingsOfEveryProfile = Effect.gen(function* () {
    const all: Array<{ homeProfileId: ProfileId | undefined; settings: ServerSettings }> = [
      { homeProfileId: undefined, settings: yield* computer.getSettings },
    ];
    for (const { id } of yield* furtherProfiles)
      yield* get(id).pipe(
        Effect.map((settings) => void all.push({ homeProfileId: id, settings })),
        Effect.catch((cause) =>
          Effect.logWarning("A profile's settings cannot be read, so its work waits.", { cause }),
        ),
      );
    return all;
  }).pipe(Effect.withSpan("ProfileSettings.settingsOfEveryProfile"));

  const settingsByThread = Effect.gen(function* () {
    const all = new Map(
      (yield* settingsOfEveryProfile).map(({ homeProfileId, settings }) => [
        homeProfileId,
        settings,
      ]),
    );
    const homes = yield* sql<{ readonly id: ThreadId; readonly home: ProfileId }>`
      SELECT thread_id AS id, json_extract(payload_json, '$.homeProfileId') AS home
      FROM orchestration_v2_projection_threads
      WHERE EXISTS (SELECT 1 FROM profiles)
        AND json_extract(payload_json, '$.homeProfileId') IS NOT NULL
    `.pipe(NodeSqliteClient.readOnly, Effect.mapError(failed(settingsPath, "find-profile")));
    const homeOf = new Map(homes.map(({ id, home }) => [id, home]));
    return (id: ThreadId) => all.get(homeOf.get(id));
  }).pipe(Effect.withSpan("ProfileSettings.settingsByThread"));

  const update = Effect.fn("ProfileSettings.update")(function* <E = never>(
    id: ProfileId,
    patch: ServerSettingsPatch,
    authorize?: (current: ServerSettings) => Effect.Effect<void, E>,
  ) {
    if (yield* isFirst(id)) return yield* computer.updateSettings(patch, authorize);
    // Read again, so a file somebody damaged meanwhile is left for them to repair.
    const { own, stored } = yield* read(fileOf(id));
    const parts = splitServerSettingsPatch(patch);
    const current = yield* computer.getSettings;
    yield* authorize?.(combine(current, own)) ?? Effect.void;
    const next = yield* normalizeServerSettings(
      ownOf(applyServerSettingsPatch(combine(current, own), parts.profile)),
    );
    const vetted = managed.vetWrite(own, next, parts.profile);
    if (vetted._tag === "Locked")
      return yield* new ServerSettingsError({
        settingsPath: fileOf(id),
        operation: "write-managed-setting",
        managedSetting: vetted.path,
        managedBy: summary?.organization,
      });
    const shared =
      Object.keys(parts.computer).length === 0
        ? current
        : yield* computer.updateSettings(parts.computer);
    if (Object.keys(parts.profile).length > 0) {
      yield* write(id, vetted.settings, stored);
      yield* computer.changed;
    }
    return effective(shared, vetted.settings);
  }, oneAtATime.withPermit);

  const offerOnlyToCaller = Effect.fn("ProfileSettings.offerOnlyToCaller")(function* (
    added: ReadonlyArray<ProviderInstanceId>,
  ) {
    const further = yield* furtherProfiles;
    if (added.length === 0 || further.length === 0) return;
    const home = yield* homeOfCaller;
    for (const id of [undefined, ...further.map(({ id }) => id)]) {
      const { withheldProviderInstances: before } = yield* forHome({ homeProfileId: id });
      const others = before.filter((instanceId) => !added.includes(instanceId));
      const withheldProviderInstances = id === home ? others : [...others, ...added];
      if (Equal.equals(before, withheldProviderInstances)) continue;
      const patch = { withheldProviderInstances };
      yield* id === undefined ? computer.updateSettings(patch) : update(id, patch);
    }
  });

  const create: ProfileSettings["createProfileSettings"] = Effect.fn("ProfileSettings.create")(
    function* (id, from) {
      const hasFile = yield* fs
        .exists(settingsPath)
        .pipe(Effect.mapError(failed(settingsPath, "check-exists")));
      if (from === "copy" && hasFile) {
        const { own, stored } = yield* read(settingsPath);
        // Folders outside the projects open access, so each profile's user allows them anew.
        const { outsideWorkspaceEditGrants: _, ...rest } = stored as Record<string, unknown>;
        const copied = { ...own, outsideWorkspaceEditGrants: [], appSettingsStart: from };
        return yield* write(id, copied, rest);
      }
      // Null asks the apps for lists they kept from before servers had them: the first profile's.
      const { defaults } = managed;
      yield* write(
        id,
        ownOf({
          ...defaults,
          favorites: defaults.favorites ?? [],
          providerModelPreferences: defaults.providerModelPreferences ?? {},
          appSettingsStart: from,
        }),
        undefined,
      );
    },
    oneAtATime.withPermit,
  );

  return {
    settingsOfThread: forThread,
    settingsOfHome: forHome,
    settingsOfCaller,
    homeOfCaller,
    settingsOfEveryProfile,
    settingsByThread,
    updateSettingsOfCaller: Effect.fn("ProfileSettings.updateSettingsOfCaller")(function* (patch) {
      const id = yield* homeOfCaller;
      return yield* id === undefined ? computer.updateSettings(patch) : update(id, patch);
    }),
    updateProfileSettings: update,
    offerOnlyToCaller,
    createProfileSettings: create,
    announceProfileSettings: computer.changed,
    hasProfileSettings: Effect.fn("ProfileSettings.has")((id) =>
      fs.exists(fileOf(id)).pipe(Effect.mapError(failed(fileOf(id), "check-exists"))),
    ),
  } satisfies ProfileSettings;
});
