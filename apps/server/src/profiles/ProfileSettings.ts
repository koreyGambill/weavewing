import {
  globalIdleCompaction,
  PROFILE_SERVER_SETTING_KEYS,
  type ProfileId,
  type ProviderInstanceId,
  type ProfilesUpdateInput,
  type ServerSettings,
  ServerSettingsError,
  type ServerSettingsPatch,
  type SettingsProblem,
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
  readProblem,
  strictSettings,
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
  /** The home itself, for work that also has to name it. */
  readonly homeOfThread: (
    id: ThreadId,
  ) => Effect.Effect<ProfileId | undefined, ServerSettingsError>;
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
  /**
   * The same for private words that go to an account. With several profiles it fails when nobody
   * says whose words they are, where other requests take the first profile.
   */
  readonly namedHomeOfCaller: Effect.Effect<ProfileId | undefined, ServerSettingsError>;
  /**
   * Why a profile's work may not use an account, or null where it may. Everything that picks an
   * account for a thread or for a text of one asks here, whatever chose the model.
   */
  readonly signInRefusal: (
    work: { readonly threadId: ThreadId } | { readonly homeProfileId: ProfileId | undefined },
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<SignInRefusal | null>;
  /** Whether every profile's settings can be read, for work that must not guess what one says. */
  readonly canReadEveryProfile: Effect.Effect<boolean>;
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
    withheld?: ReadonlyArray<ProviderInstanceId>,
  ) => Effect.Effect<void, ServerSettingsError>;
  /** Sends open apps the settings of every profile, once a new one is stored. */
  readonly announceProfileSettings: Effect.Effect<void>;
  /** The settings files nobody can read now, and what applies in their place. */
  readonly settingsProblems: Effect.Effect<ReadonlyArray<SettingsProblem>>;
  /** What the app shows for each further profile. Strict settings where its own can't be read. */
  readonly settingsOfFurtherProfiles: Effect.Effect<
    Readonly<Record<ProfileId, ServerSettings>>,
    ServerSettingsError
  >;
  /** Whether strict settings apply because `settings.json` was damaged when the server started. */
  readonly isStrict: Effect.Effect<boolean>;
  /** Reads every settings file again, once the user has repaired one. */
  readonly rereadSettings: Effect.Effect<void, ServerSettingsError>;
  /** Whether a file for this profile is there, also from a profile that is gone. */
  readonly hasProfileSettings: (id: ProfileId) => Effect.Effect<boolean, ServerSettingsError>;
}

export type SignInRefusal = "not-offered" | "unreadable";
export const signInRefusalMessage = (refusal: SignInRefusal) =>
  refusal === "unreadable"
    ? "The settings that say which accounts this profile offers could not be read. The server's log names the file."
    : "This thread's profile doesn't offer this account. Choose another model, or offer the account in the profile's settings.";

/** The profile's part of the settings service for tests in which there is one profile. */
export const oneProfileSettings = (
  getSettings: Effect.Effect<ServerSettings, ServerSettingsError>,
  updateSettings: ProfileSettings["updateSettingsOfCaller"] = () =>
    Effect.die("These test settings are only read."),
): ProfileSettings => ({
  settingsOfThread: () => getSettings,
  homeOfThread: () => Effect.undefined,
  settingsOfHome: () => getSettings,
  settingsOfCaller: getSettings,
  homeOfCaller: Effect.undefined,
  namedHomeOfCaller: Effect.undefined,
  signInRefusal: (_work, instanceId) =>
    getSettings.pipe(
      Effect.map(({ withheldProviderInstances }): SignInRefusal | null =>
        withheldProviderInstances.includes(instanceId) ? "not-offered" : null,
      ),
      Effect.orElseSucceed((): SignInRefusal => "unreadable"),
    ),
  canReadEveryProfile: Effect.succeed(true),
  settingsOfEveryProfile: Effect.map(getSettings, (settings) => [
    { homeProfileId: undefined, settings },
  ]),
  settingsByThread: Effect.map(getSettings, (settings) => () => settings),
  updateSettingsOfCaller: updateSettings,
  updateProfileSettings: () => Effect.die("These test settings have one profile."),
  offerOnlyToCaller: () => Effect.void,
  createProfileSettings: () => Effect.die("These test settings have one profile."),
  announceProfileSettings: Effect.void,
  settingsProblems: Effect.succeed([]),
  settingsOfFurtherProfiles: Effect.succeed({}),
  isStrict: Effect.succeed(false),
  rereadSettings: Effect.void,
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
  /** Set while `settings.json` can't be read. */
  readonly problem: Effect.Effect<SettingsProblem | null, ServerSettingsError>;
  readonly reread: Effect.Effect<void, ServerSettingsError>;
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

  /** With the lock, or a save that ends during the read would be undone in memory. */
  const readFirst = Effect.fn("ProfileSettings.readFirst")(function* (id: ProfileId) {
    const own = known.get(id) ?? (yield* read(fileOf(id))).own;
    known.set(id, own);
    return own;
  }, oneAtATime.withPermit);

  const get = Effect.fn("ProfileSettings.get")(function* (id: ProfileId) {
    const shared = yield* computer.getSettings;
    if (yield* isFirst(id)) return shared;
    return effective(shared, known.get(id) ?? (yield* readFirst(id)));
  });

  const forHome: ProfileSettings["settingsOfHome"] = ({ homeProfileId }) =>
    homeProfileId === undefined ? computer.getSettings : get(homeProfileId);

  const homeOfThread: ProfileSettings["homeOfThread"] = Effect.fn("ProfileSettings.homeOfThread")(
    function* (id) {
      const [row] = yield* sql<{ readonly found: number | null; readonly home: ProfileId | null }>`
        SELECT (SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = ${id}) AS found,
          (SELECT json_extract(payload_json, '$.homeProfileId')
            FROM orchestration_v2_projection_threads WHERE thread_id = ${id}) AS home
        WHERE EXISTS (SELECT 1 FROM profiles)
      `.pipe(NodeSqliteClient.readOnly, Effect.mapError(failed(settingsPath, "find-profile")));
      // With one profile there is nothing to look up, and nothing that could fail.
      if (row === undefined) return undefined;
      if (row.found === null)
        return yield* new ServerSettingsError({ settingsPath, operation: "find-profile" });
      return row.home ?? undefined;
    },
  );
  const forThread: ProfileSettings["settingsOfThread"] = (id) =>
    Effect.flatMap(homeOfThread(id), (homeProfileId) => forHome({ homeProfileId }));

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
  const namedHomeOfCaller = Effect.gen(function* () {
    const isNamed =
      (yield* furtherProfiles).length === 0 ||
      (yield* OpenProfile) !== undefined ||
      (yield* agentHome(sql).pipe(Effect.mapError(failed(settingsPath, "find-profile")))) !==
        undefined;
    if (!isNamed)
      return yield* new ServerSettingsError({ settingsPath, operation: "find-profile" });
    return yield* homeOfCaller;
  }).pipe(Effect.withSpan("ProfileSettings.namedHomeOfCaller"));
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

  /**
   * Nothing in here may ask the database: a profile is created with the database's writer in hand,
   * and then waits for this lock.
   */
  const updateFurther = Effect.fn("ProfileSettings.updateFurther")(function* <E = never>(
    id: ProfileId,
    patchOf: (own: ServerSettings) => ServerSettingsPatch,
    authorize?: (current: ServerSettings) => Effect.Effect<void, E>,
  ) {
    // Read again, so a file somebody damaged meanwhile is left for them to repair.
    const { own, stored } = yield* read(fileOf(id));
    const parts = splitServerSettingsPatch(patchOf(own));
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
    const changesOwn = Object.keys(parts.profile).length > 0;
    // Both parts or none: the one that can be taken back goes first.
    if (changesOwn) yield* write(id, vetted.settings, stored);
    const shared =
      Object.keys(parts.computer).length === 0
        ? current
        : yield* computer.updateSettings(parts.computer).pipe(
            Effect.onError(() =>
              changesOwn
                ? write(id, own, stored).pipe(
                    Effect.ignore({
                      log: "Error",
                      message: "Could not take back a profile's part.",
                    }),
                  )
                : Effect.void,
            ),
          );
    if (changesOwn) yield* computer.changed;
    return effective(shared, vetted.settings);
  }, oneAtATime.withPermit);

  const update = Effect.fn("ProfileSettings.update")(function* <E = never>(
    id: ProfileId,
    patch: ServerSettingsPatch,
    authorize?: (current: ServerSettings) => Effect.Effect<void, E>,
  ) {
    return yield* (yield* isFirst(id))
      ? computer.updateSettings(patch, authorize)
      : updateFurther(id, () => patch, authorize);
  });

  /**
   * What the file says now, or an error. Elsewhere the last settings that could be read go on, but a
   * damaged list of accounts could have withheld one that they offer.
   */
  const asStored = Effect.fn("ProfileSettings.asStored")(function* (home: ProfileId | undefined) {
    if (home !== undefined && !(yield* isFirst(home)))
      return effective(
        yield* computer.getSettings,
        (yield* read(fileOf(home)).pipe(Effect.tapError(() => computer.changed))).own,
      );
    if ((yield* computer.problem) !== null)
      return yield* new ServerSettingsError({ settingsPath, operation: "read-file" });
    return yield* computer.getSettings;
  });

  const signInRefusal: ProfileSettings["signInRefusal"] = Effect.fn(
    "ProfileSettings.signInRefusal",
  )(
    function* (work, instanceId) {
      // With one profile there is nothing to withhold, and nothing that could fail here.
      if ((yield* furtherProfiles).length === 0) return null;
      const home = "threadId" in work ? yield* homeOfThread(work.threadId) : work.homeProfileId;
      const { withheldProviderInstances } = yield* asStored(home);
      return withheldProviderInstances.includes(instanceId) ? "not-offered" : null;
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not read which accounts a profile offers.", { cause }).pipe(
        Effect.as("unreadable" as const),
      ),
    ),
  );

  /** Files that were damaged when somebody last looked. */
  const damaged = new Set<ProfileId>();
  const problemOf = (id: ProfileId) =>
    read(fileOf(id)).pipe(
      Effect.map(({ own }): ReadonlyArray<SettingsProblem> => {
        // Its settings apply as soon as the notice goes.
        if (damaged.delete(id)) known.set(id, own);
        return [];
      }),
      Effect.catch((error) => {
        damaged.add(id);
        return Effect.succeed([
          {
            path: fileOf(id),
            profileId: id,
            isKept: known.has(id),
            ...readProblem(error),
          } satisfies SettingsProblem,
        ]);
      }),
      oneAtATime.withPermit,
    );
  const settingsProblems = Effect.gen(function* () {
    const ofComputer = yield* computer.problem;
    const further = yield* Effect.forEach(yield* furtherProfiles, ({ id }) => problemOf(id));
    return [...(ofComputer === null ? [] : [ofComputer]), ...further.flat()];
  }).pipe(
    // A database that can't answer has its own notice.
    Effect.orElseSucceed((): ReadonlyArray<SettingsProblem> => []),
    Effect.withSpan("ProfileSettings.settingsProblems"),
  );
  const settingsOfFurtherProfiles = Effect.gen(function* () {
    const shared = yield* computer.getSettings;
    const all: Record<ProfileId, ServerSettings> = {};
    for (const { id } of yield* furtherProfiles)
      all[id] = yield* get(id).pipe(
        Effect.orElseSucceed(() => effective(shared, strictSettings(ownOf(managed.defaults)))),
      );
    return all;
  }).pipe(Effect.withSpan("ProfileSettings.settingsOfFurtherProfiles"));

  /** A file that still can't be read keeps the settings that applied before. */
  const rereadSettings = Effect.suspend(() =>
    Effect.forEach([...known.keys()], (id) =>
      read(fileOf(id)).pipe(
        Effect.map(({ own }) => void known.set(id, own)),
        Effect.ignore,
      ),
    ),
  ).pipe(oneAtATime.withPermit, Effect.andThen(computer.reread));

  const canReadEveryProfile = computer.problem.pipe(
    Effect.filterOrFail((problem) => problem === null),
    Effect.andThen(furtherProfiles),
    Effect.flatMap(Effect.forEach(({ id }) => get(id), { discard: true })),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

  const offerOnlyToCaller = Effect.fn("ProfileSettings.offerOnlyToCaller")(function* (
    added: ReadonlyArray<ProviderInstanceId>,
  ) {
    const further = yield* furtherProfiles;
    if (added.length === 0 || further.length === 0) return;
    const home = yield* homeOfCaller;
    const next = (id: ProfileId | undefined, before: ReadonlyArray<ProviderInstanceId>) => {
      const others = before.filter((instanceId) => !added.includes(instanceId));
      return id === home ? others : [...others, ...added];
    };
    const { withheldProviderInstances: before } = yield* computer.getSettings;
    const ofFirst = next(undefined, before);
    if (!Equal.equals(before, ofFirst))
      yield* computer.updateSettings({ withheldProviderInstances: ofFirst });
    for (const { id } of further)
      yield* updateFurther(id, (own) => ({
        withheldProviderInstances: next(id, own.withheldProviderInstances),
      }));
  });

  const create: ProfileSettings["createProfileSettings"] = Effect.fn("ProfileSettings.create")(
    function* (id, from, withheld) {
      const chosen = withheld === undefined ? {} : { withheldProviderInstances: withheld };
      const hasFile = yield* fs
        .exists(settingsPath)
        .pipe(Effect.mapError(failed(settingsPath, "check-exists")));
      if (from === "copy" && hasFile) {
        const { own, stored } = yield* read(settingsPath);
        // Folders outside the projects open access, so each profile's user allows them anew.
        const { outsideWorkspaceEditGrants: _, ...rest } = stored as Record<string, unknown>;
        const copied = {
          ...own,
          outsideWorkspaceEditGrants: [],
          appSettingsStart: from,
          ...chosen,
        };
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
          ...chosen,
        }),
        undefined,
      );
    },
    oneAtATime.withPermit,
  );

  return {
    settingsOfThread: forThread,
    homeOfThread,
    settingsOfHome: forHome,
    settingsOfCaller,
    homeOfCaller,
    namedHomeOfCaller,
    signInRefusal,
    canReadEveryProfile,
    settingsOfEveryProfile,
    settingsByThread,
    updateSettingsOfCaller: Effect.fn("ProfileSettings.updateSettingsOfCaller")(function* (patch) {
      const id = yield* homeOfCaller;
      return yield* id === undefined ? computer.updateSettings(patch) : update(id, patch);
    }),
    updateProfileSettings: update,
    offerOnlyToCaller,
    settingsProblems,
    settingsOfFurtherProfiles,
    isStrict: computer.problem.pipe(
      Effect.map((problem) => problem !== null && !problem.isKept),
      Effect.orElseSucceed(() => true),
    ),
    rereadSettings,
    createProfileSettings: create,
    announceProfileSettings: computer.changed,
    hasProfileSettings: Effect.fn("ProfileSettings.has")((id) =>
      fs.exists(fileOf(id)).pipe(Effect.mapError(failed(fileOf(id), "check-exists"))),
    ),
  } satisfies ProfileSettings;
});
