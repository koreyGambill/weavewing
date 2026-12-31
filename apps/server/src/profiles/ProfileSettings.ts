import {
  globalIdleCompaction,
  PROFILE_SERVER_SETTING_KEYS,
  type ProfileId,
  type ProfilesUpdateInput,
  type ServerSettings,
  ServerSettingsError,
  type ServerSettingsPatch,
  splitServerSettingsPatch,
  withIdleCompaction,
} from "@weave/contracts";
import { writeFileStringAtomically } from "@weave/shared/atomicWrite";
import { applyServerSettingsPatch } from "@weave/shared/serverSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as Struct from "effect/Struct";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import { profileFileName } from "./profileFiles.ts";

/**
 * Each profile's settings. The first profile's are in `settings.json`, with the computer's. A
 * further profile has a file of its own that holds only what differs from the defaults.
 *
 * A file that is damaged or missing is an error, never the defaults: those let agents do more than
 * the user may have allowed. What was read before stays in force until the server restarts.
 */
export class ProfileSettings extends Context.Service<
  ProfileSettings,
  {
    /** What applies to a profile's work: its own settings and the computer's. */
    readonly get: (id: ProfileId) => Effect.Effect<ServerSettings, ServerSettingsError>;
    /** Changes the profile's own settings, and the computer's where the patch names those. */
    readonly update: (
      id: ProfileId,
      patch: ServerSettingsPatch,
    ) => Effect.Effect<ServerSettings, ServerSettingsError>;
    /** Writes the file of a profile that is being made. */
    readonly create: (
      id: ProfileId,
      from: Extract<ProfilesUpdateInput, { readonly _tag: "create" }>["settings"],
    ) => Effect.Effect<void, ServerSettingsError>;
    /** Whether a file for this profile is there, also from a profile that is gone. */
    readonly has: (id: ProfileId) => Effect.Effect<boolean, ServerSettingsError>;
  }
>()("weave/profiles/ProfileSettings") {}

// `compactIdleThreads` says the same as `idleCompaction` to older apps.
const OWN_KEYS = [...PROFILE_SERVER_SETTING_KEYS, "compactIdleThreads"] as const;

const make = Effect.gen(function* () {
  const { settingsPath, stateDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const computer = yield* ServerSettingsModule.ServerSettingsService;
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
    const { settings, stored } = yield* ServerSettingsModule.decodeSettingsFile(raw, managed).pipe(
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
    yield* ServerSettingsModule.encodeSettingsFile(own, managed, Effect.succeed(stored)).pipe(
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

  const update = Effect.fn("ProfileSettings.update")(function* (
    id: ProfileId,
    patch: ServerSettingsPatch,
  ) {
    if (yield* isFirst(id)) return yield* computer.updateSettings(patch);
    // Read again, so a file somebody damaged meanwhile is left for them to repair.
    const { own, stored } = yield* read(fileOf(id));
    const parts = splitServerSettingsPatch(patch);
    const current = yield* computer.getSettings;
    const next = yield* ServerSettingsModule.normalizeServerSettings(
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
    if (Object.keys(parts.profile).length > 0) yield* write(id, vetted.settings, stored);
    return effective(shared, vetted.settings);
  }, oneAtATime.withPermit);

  const create: ProfileSettings["Service"]["create"] = Effect.fn("ProfileSettings.create")(
    function* (id, from) {
      const hasFile = yield* fs
        .exists(settingsPath)
        .pipe(Effect.mapError(failed(settingsPath, "check-exists")));
      if (from === "copy" && hasFile) {
        const { own, stored } = yield* read(settingsPath);
        // Folders outside the projects open access, so each profile's user allows them anew.
        const { outsideWorkspaceEditGrants: _, ...rest } = stored as Record<string, unknown>;
        return yield* write(id, { ...own, outsideWorkspaceEditGrants: [] }, rest);
      }
      // Null asks the apps for lists they kept from before servers had them: the first profile's.
      const { defaults } = managed;
      yield* write(
        id,
        ownOf({
          ...defaults,
          favorites: defaults.favorites ?? [],
          providerModelPreferences: defaults.providerModelPreferences ?? {},
        }),
        undefined,
      );
    },
    oneAtATime.withPermit,
  );

  return ProfileSettings.of({
    get,
    update,
    create,
    has: Effect.fn("ProfileSettings.has")((id) =>
      fs.exists(fileOf(id)).pipe(Effect.mapError(failed(fileOf(id), "check-exists"))),
    ),
  });
});

export const layer = Layer.effect(ProfileSettings, make);
