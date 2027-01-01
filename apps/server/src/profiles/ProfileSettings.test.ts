import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  type ManagedPolicyDocument,
  PROFILE_SERVER_SETTING_KEYS,
  type ProfileServerSettingKey,
  ProfileId,
  ProjectId,
  ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type ServerSettings as ServerSettingsValue,
  type ServerSettingsPatch,
} from "@weave/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadNotes from "../threadNotes/ThreadNotes.ts";
import { OpenProfile } from "./openProfile.ts";
import * as Profiles from "./Profiles.ts";

const layer = (policy?: ManagedPolicyDocument) =>
  Profiles.layer.pipe(
    Layer.provide(
      Layer.succeed(ThreadNotes.ThreadNotes, {
        hasPage: () => Effect.succeed(false),
      } as unknown as ThreadNotes.ThreadNotes["Service"]),
    ),
    Layer.provideMerge(ServerSettings.layer.pipe(Layer.provide(ServerSecretStore.layer))),
    Layer.provideMerge(ManagedPolicy.layerTest(policy)),
    Layer.provideMerge(Layer.fresh(Sqlite.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "profile-settings-" })),
    ),
    Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );
const open = Effect.provideService(Profiles.MayCreate, true);

/** Stricter than the defaults, with lists and choices of its own. */
const WORK: ServerSettingsPatch = {
  defaultRuntimeMode: "approval-required",
  enableAgentBrowserAccess: false,
  outsideWorkspaceEditGrants: [{ kind: "workspace", path: "/shared" }],
  idleCompaction: "beforeCacheExpires",
  favorites: [{ provider: ProviderInstanceId.make("codex"), model: "gpt-5" }],
  defaultTheme: "forest",
  branchNamePrefix: "work/",
  keepAwakeWhileAgentsWork: true,
};

const makeProfiles = Effect.fnUntraced(function* (settings: "fresh" | "copy") {
  const computer = yield* ServerSettings.ServerSettingsService;
  yield* computer.updateSettings(WORK);
  const [work, personal] = yield* (yield* Profiles.Profiles).update({
    _tag: "create",
    first: { name: "Work", symbol: "briefcase", color: "indigo" },
    profile: { name: "Personal", symbol: "home", color: "emerald" },
    settings,
  });
  const { settingsPath, stateDir } = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const file = path.join(stateDir, "profile-settings", `${personal!.id}.json`);
  return { work: work!.id, personal: personal!.id, file, settingsPath };
});
const readFile = (file: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(file));
/** By profile, as the app asks. */
const asked = Effect.map(ServerSettings.ServerSettingsService, (settings) => ({
  get: (homeProfileId: ProfileId) => settings.settingsOfHome({ homeProfileId }),
  update: settings.updateProfileSettings,
}));
const own = (settings: ServerSettingsValue) => Struct.pick(settings, PROFILE_SERVER_SETTING_KEYS);

it.effect("starts fresh with the defaults, and changes only its own file", () =>
  Effect.gen(function* () {
    const { work, personal, settingsPath } = yield* makeProfiles("fresh");
    const { get, update } = yield* asked;
    const before = yield* readFile(settingsPath);
    const fresh = yield* get(personal);
    assert.deepEqual(own(fresh), {
      ...own(DEFAULT_SERVER_SETTINGS),
      idleCompaction: "off",
      // Null would ask an app for the lists it kept for the first profile.
      favorites: [],
      providerModelPreferences: {},
    });
    assert.isFalse(fresh.compactIdleThreads);
    assert.isTrue(fresh.keepAwakeWhileAgentsWork);

    yield* update(personal, { defaultRuntimeMode: "auto-accept-edits", defaultTheme: "night" });
    const changed = yield* get(personal);
    assert.equal(changed.defaultRuntimeMode, "auto-accept-edits");
    assert.equal(changed.defaultTheme, "night");
    assert.equal(yield* readFile(settingsPath), before);
    const first = yield* get(work);
    assert.equal(first.defaultRuntimeMode, "approval-required");
    assert.equal(first.defaultTheme, "forest");

    // One that is the computer's goes to both, also when it comes with the profile's own.
    yield* update(personal, { keepAwakeWhileAgentsWork: false, branchNamePrefix: "me/" });
    assert.isFalse((yield* get(work)).keepAwakeWhileAgentsWork);
    assert.isFalse((yield* get(personal)).keepAwakeWhileAgentsWork);
    assert.equal((yield* get(work)).branchNamePrefix, "work/");
    assert.equal((yield* get(personal)).branchNamePrefix, "me/");
  }).pipe(open, Effect.provide(layer())),
);

it.effect("copies the first profile's settings once, but no folder outside the projects", () =>
  Effect.gen(function* () {
    const { work, personal } = yield* makeProfiles("copy");
    const { get, update } = yield* asked;
    assert.deepEqual(own(yield* get(personal)), {
      ...own(yield* get(work)),
      outsideWorkspaceEditGrants: [],
      // Each device then copies its own settings for the app.
      appSettingsStart: "copy",
    });
    yield* update(work, { defaultRuntimeMode: "full-access", branchNamePrefix: "new/" });
    const copy = yield* get(personal);
    assert.equal(copy.defaultRuntimeMode, "approval-required");
    assert.equal(copy.branchNamePrefix, "work/");
  }).pipe(open, Effect.provide(layer())),
);

it.effect("never takes defaults or another profile's settings for a file it cannot read", () =>
  Effect.gen(function* () {
    const { work, personal, file } = yield* makeProfiles("copy");
    const fs = yield* FileSystem.FileSystem;
    const running = yield* asked;
    yield* fs.writeFileString(file, '{ "defaultRuntimeMode": ');

    // What was read before stays, and a change does not replace the file.
    assert.equal((yield* running.get(personal)).defaultRuntimeMode, "approval-required");
    const refused = yield* Effect.flip(running.update(personal, { defaultTheme: "night" }));
    assert.equal(refused.settingsPath, file);
    assert.equal(yield* readFile(file), '{ "defaultRuntimeMode": ');

    const afterRestart = Effect.gen(function* () {
      const { get } = yield* asked;
      assert.equal((yield* get(work)).defaultRuntimeMode, "approval-required");
      return yield* Effect.flip(get(personal));
    }).pipe(
      Effect.provide(
        Layer.fresh(ServerSettings.layer.pipe(Layer.provide(ServerSecretStore.layer))),
      ),
    );
    assert.include((yield* afterRestart).message, file);
    yield* fs.writeFileString(file, '{ "defaultRuntimeMode": "whatever" }');
    assert.include((yield* afterRestart).message, file);
    yield* fs.remove(file);
    assert.include((yield* afterRestart).message, file);
    const unknown = yield* Effect.flip(running.get(ProfileId.make("gone")));
    assert.equal(unknown.operation, "find-profile");
  }).pipe(open, Effect.provide(layer())),
);

const DAMAGED = '{ "defaultRuntimeMode": ';
/** The settings as a server finds them that starts now. */
const afterRestart = Effect.provide(
  Layer.fresh(ServerSettings.layer.pipe(Layer.provide(ServerSecretStore.layer))),
);

it.effect("keeps to a damaged file's last settings while it runs, and to strict ones later", () =>
  Effect.gen(function* () {
    const { work, personal, settingsPath } = yield* makeProfiles("copy");
    const fs = yield* FileSystem.FileSystem;
    const settings = yield* ServerSettings.ServerSettingsService;
    const codex = ProviderInstanceId.make("codex");
    const whole = yield* readFile(settingsPath);
    yield* fs.writeFileString(settingsPath, DAMAGED);
    yield* settings.rereadSettings;

    const kept = yield* settings.settingsOfHome({ homeProfileId: work });
    assert.equal(kept.branchNamePrefix, "work/");
    assert.isFalse(kept.enableAgentBrowserAccess);
    assert.isFalse(yield* settings.isStrict);
    assert.deepEqual(yield* settings.settingsProblems, [{ path: settingsPath, isKept: true }]);
    // The list that could withhold an account is in there, so Work uses none. Personal's is whole.
    assert.equal(yield* settings.signInRefusal({ homeProfileId: work }, codex), "unreadable");
    assert.isNull(yield* settings.signInRefusal({ homeProfileId: personal }, codex));

    yield* Effect.gen(function* () {
      const later = yield* ServerSettings.ServerSettingsService;
      const strict = yield* later.settingsOfHome({ homeProfileId: work });
      assert.deepInclude(strict, {
        defaultRuntimeMode: "approval-required",
        enableAgentBrowserAccess: false,
        enableAgentDeviceAccess: false,
        outsideWorkspaceEditGrants: [],
        continueThreadsAfterServerUpdate: false,
        worktreeProvider: "off",
      });
      assert.isTrue(yield* later.isStrict);
      assert.deepEqual(yield* later.settingsProblems, [{ path: settingsPath, isKept: false }]);
      assert.equal(yield* readFile(settingsPath), DAMAGED);

      yield* fs.writeFileString(settingsPath, whole);
      yield* later.rereadSettings;
      assert.isFalse(yield* later.isStrict);
      assert.deepEqual(yield* later.settingsProblems, []);
      const repaired = yield* later.settingsOfHome({ homeProfileId: work });
      assert.equal(repaired.branchNamePrefix, "work/");
    }).pipe(afterRestart);
  }).pipe(open, Effect.provide(layer())),
);

/** Lets the time go on, which the server waits for, until a piece of work is done. */
const finish = Effect.fnUntraced(function* <A, E>(work: Fiber.Fiber<A, E>) {
  while (work.pollUnsafe() === undefined) yield* TestClock.adjust("100 millis");
  return yield* Fiber.await(work);
});

it.effect("keeps the last settings while the file is missing, and writes no new one", () =>
  Effect.gen(function* () {
    const { work, settingsPath } = yield* makeProfiles("fresh");
    const fs = yield* FileSystem.FileSystem;
    const settings = yield* ServerSettings.ServerSettingsService;
    const mode = Effect.map(
      settings.settingsOfHome({ homeProfileId: work }),
      ({ defaultRuntimeMode }) => defaultRuntimeMode,
    );
    const whole = yield* readFile(settingsPath);
    yield* fs.remove(settingsPath);
    const save = yield* Effect.forkChild(settings.updateSettings({ branchNamePrefix: "new/" }));
    assert.isTrue(Exit.isFailure(yield* finish(save)));
    assert.isFalse(yield* fs.exists(settingsPath));
    yield* finish(yield* Effect.forkChild(settings.rereadSettings));
    assert.equal(yield* mode, "approval-required");
    assert.deepEqual(yield* settings.settingsProblems, [
      { path: settingsPath, isKept: true, isMissing: true },
    ]);

    yield* fs.writeFileString(settingsPath, whole);
    yield* settings.rereadSettings;
    assert.deepEqual(yield* settings.settingsProblems, []);

    // At a start, no file means a new installation.
    yield* fs.remove(settingsPath);
    yield* Effect.gen(function* () {
      const later = yield* ServerSettings.ServerSettingsService;
      assert.deepEqual(yield* later.settingsProblems, []);
      assert.isFalse(yield* later.isStrict);
    }).pipe(afterRestart);
  }).pipe(open, Effect.provide(layer())),
);

it.effect("waits for a file that a tool is just replacing", () =>
  Effect.gen(function* () {
    const { work, settingsPath } = yield* makeProfiles("fresh");
    const fs = yield* FileSystem.FileSystem;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* fs.remove(settingsPath);
    const reading = yield* Effect.forkChild(settings.rereadSettings, { startImmediately: true });
    for (let steps = 0; steps < 3; steps++) {
      yield* fs.exists(settingsPath);
      yield* TestClock.adjust("100 millis");
    }
    assert.isUndefined(reading.pollUnsafe());
    yield* fs.writeFileString(settingsPath, '{ "branchNamePrefix": "garden/" }');
    yield* finish(reading);
    assert.deepEqual(yield* settings.settingsProblems, []);
    const { branchNamePrefix } = yield* settings.settingsOfHome({ homeProfileId: work });
    assert.equal(branchNamePrefix, "garden/");
  }).pipe(open, Effect.provide(layer())),
);

it.effect("treats a link that leads nowhere at a start like a damaged file", () =>
  Effect.gen(function* () {
    const { settingsPath } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const target = path.join(path.dirname(settingsPath), "dotfiles", "settings.json");
    yield* fs.symlink(target, settingsPath);
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const strict = yield* settings.settingsOfHome({ homeProfileId: undefined });
      assert.equal(strict.defaultRuntimeMode, "approval-required");
      assert.deepEqual(yield* settings.settingsProblems, [
        { path: settingsPath, isKept: false, isMissing: true },
      ]);
    }).pipe(afterRestart);
  }).pipe(open, Effect.provide(layer())),
);

it.effect("says that it isn't allowed to read a file, and treats it like a damaged one", () =>
  Effect.gen(function* () {
    const { work, personal, settingsPath, file } = yield* makeProfiles("copy");
    const fs = yield* FileSystem.FileSystem;
    const settings = yield* ServerSettings.ServerSettingsService;
    const whole = yield* readFile(settingsPath);
    yield* fs.chmod(settingsPath, 0o000);
    yield* fs.chmod(file, 0o000);
    // Windows has no such permissions, and root reads everything.
    if (Exit.isSuccess(yield* Effect.exit(readFile(settingsPath)))) return;
    yield* settings.rereadSettings;
    const problems = (isKept: boolean) => [
      { path: settingsPath, isKept, isForbidden: true as const },
      { path: file, profileId: personal, isKept, isForbidden: true as const },
    ];
    assert.deepEqual(yield* settings.settingsProblems, problems(true));
    const kept = yield* settings.settingsOfHome({ homeProfileId: work });
    assert.equal(kept.branchNamePrefix, "work/");
    assert.isTrue(
      Exit.isFailure(yield* Effect.exit(settings.updateSettings({ branchNamePrefix: "new/" }))),
    );

    yield* Effect.gen(function* () {
      const later = yield* ServerSettings.ServerSettingsService;
      const strict = yield* later.settingsOfHome({ homeProfileId: work });
      assert.equal(strict.defaultRuntimeMode, "approval-required");
      assert.isTrue(yield* later.isStrict);
      assert.deepEqual(yield* later.settingsProblems, problems(false));
      yield* fs.chmod(settingsPath, 0o600);
      yield* fs.chmod(file, 0o600);
      yield* later.rereadSettings;
      assert.deepEqual(yield* later.settingsProblems, []);
      assert.equal(yield* readFile(settingsPath), whole);
    }).pipe(afterRestart);
  }).pipe(open, Effect.provide(layer())),
);

it.effect("shows strict settings, never another profile's, for a file it can't read", () =>
  Effect.gen(function* () {
    const { personal, file } = yield* makeProfiles("copy");
    const fs = yield* FileSystem.FileSystem;
    const settings = yield* ServerSettings.ServerSettingsService;
    const codex = ProviderInstanceId.make("codex");
    assert.isNull(yield* settings.signInRefusal({ homeProfileId: personal }, codex));
    yield* fs.writeFileString(file, DAMAGED);

    // Read well before, and still no account is offered on the strength of that.
    assert.equal(yield* settings.signInRefusal({ homeProfileId: personal }, codex), "unreadable");
    const problems = [{ path: file, profileId: personal, isKept: true }];
    assert.deepEqual(yield* settings.settingsProblems, problems);
    // Checked again too early, the last settings still go on.
    yield* settings.rereadSettings;
    assert.deepEqual(yield* settings.settingsProblems, problems);
    const kept = yield* settings.settingsOfHome({ homeProfileId: personal });
    assert.equal(kept.branchNamePrefix, "work/");
    yield* Effect.gen(function* () {
      const later = yield* ServerSettings.ServerSettingsService;
      const shown = (yield* later.settingsOfFurtherProfiles)[personal]!;
      assert.equal(shown.defaultRuntimeMode, "approval-required");
      assert.isFalse(shown.enableAgentBrowserAccess);
      // Work's own.
      assert.notEqual(shown.branchNamePrefix, "work/");
      assert.deepEqual(yield* later.settingsProblems, [
        { path: file, profileId: personal, isKept: false },
      ]);
    }).pipe(afterRestart);
  }).pipe(open, Effect.provide(layer())),
);

it.effect("refuses an account the administrator withholds, in every profile", () =>
  Effect.gen(function* () {
    const { work, personal } = yield* makeProfiles("fresh");
    const { signInRefusal } = yield* ServerSettings.ServerSettingsService;
    const codex = ProviderInstanceId.make("codex");
    for (const homeProfileId of [undefined, work, personal])
      assert.equal(yield* signInRefusal({ homeProfileId }, codex), "not-offered");
    const claude = ProviderInstanceId.make("claudeAgent");
    assert.isNull(yield* signInRefusal({ homeProfileId: personal }, claude));
  }).pipe(
    open,
    Effect.provide(
      layer({
        schemaVersion: 1,
        organization: "Example",
        settings: { withheldProviderInstances: { value: ["codex"], locked: true } },
      }),
    ),
  ),
);

it.effect("applies a profile's repaired file as soon as its notice goes", () =>
  Effect.gen(function* () {
    const { personal, file } = yield* makeProfiles("copy");
    const fs = yield* FileSystem.FileSystem;
    const settings = yield* ServerSettings.ServerSettingsService;
    const prefix = Effect.map(
      settings.settingsOfHome({ homeProfileId: personal }),
      ({ branchNamePrefix }) => branchNamePrefix,
    );
    yield* fs.writeFileString(file, DAMAGED);
    assert.lengthOf(yield* settings.settingsProblems, 1);
    assert.equal(yield* prefix, "work/");
    yield* fs.writeFileString(file, '{ "branchNamePrefix": "garden/" }');
    assert.deepEqual(yield* settings.settingsProblems, []);
    assert.equal(yield* prefix, "garden/");
  }).pipe(open, Effect.provide(layer())),
);

it.effect("holds every profile to the administrator's policy, without storing it", () =>
  Effect.gen(function* () {
    const { personal, file } = yield* makeProfiles("fresh");
    const { get, update } = yield* asked;
    const settings = yield* get(personal);
    assert.equal(settings.defaultRuntimeMode, "auto-accept-edits");
    assert.isFalse(settings.enableAgentDeviceAccess);
    const refused = yield* Effect.flip(update(personal, { enableAgentDeviceAccess: true }));
    assert.equal(refused.operation, "write-managed-setting");
    yield* update(personal, { defaultTheme: "night" });
    assert.notInclude(yield* readFile(file), "auto-accept-edits");
  }).pipe(
    open,
    Effect.provide(
      layer({
        schemaVersion: 1,
        organization: "Example",
        settings: { enableAgentDeviceAccess: { value: false, locked: true } },
        limits: { maxRuntimeMode: "auto-accept-edits" },
      }),
    ),
  ),
);

/**
 * Settings a profile may leave unset. The compiler accepts shared settings where code takes one of
 * these, so check who reads a new one, and that they ask for the profile's settings.
 */
type Unset<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? K : never }[keyof T];
const OPTIONAL: Record<Unset<ServerSettingsValue> & ProfileServerSettingKey, unknown> = {
  idleCompaction: "onReturn",
  usageModelFilter: { hiddenModels: [] },
};

const leavesOutEverySetting = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  yield* settings.updateSettings({ ...WORK, idleCompaction: "onReturn" });
  const read = yield* settings.getSettings;
  const inSnapshot = yield* settings.withSettingsSnapshot(Effect.succeed);
  for (const key of [...PROFILE_SERVER_SETTING_KEYS, ...Object.keys(OPTIONAL)]) {
    assert.notProperty(read, key);
    assert.notProperty(inSnapshot, key);
  }
  assert.equal((yield* settings.settingsOfCaller).idleCompaction, "onReturn");
});

it.effect("leaves every setting of a profile out of what all share", () =>
  leavesOutEverySetting.pipe(Effect.provide(layer())),
);

it.effect("leaves the same out of the settings that other tests use", () =>
  leavesOutEverySetting.pipe(Effect.provide(ServerSettings.layerTest())),
);

it.effect("stores the accounts chosen for a profile together with it", () =>
  Effect.gen(function* () {
    const claude = ProviderInstanceId.make("claudeAgent");
    const codex = ProviderInstanceId.make("codex");
    yield* makeProfiles("fresh");
    const { get, update } = yield* asked;
    const profiles = yield* Profiles.Profiles;
    const [work] = yield* profiles
      .subscribe()
      .pipe(Stream.runHead, Effect.flatMap(Effect.fromOption));
    yield* update(work!.id, { withheldProviderInstances: [claude] });
    const made = Effect.fnUntraced(function* (
      name: string,
      settings: "fresh" | "copy",
      chosen: { readonly withheldProviderInstances?: ReadonlyArray<ProviderInstanceId> },
    ) {
      const profile = { name, symbol: "book", color: "rose" } as const;
      const list = yield* profiles.update({ _tag: "create", settings, profile, ...chosen });
      return (yield* get(list.at(-1)!.id)).withheldProviderInstances;
    });
    assert.deepEqual(yield* made("A", "fresh", { withheldProviderInstances: [codex] }), [codex]);
    assert.deepEqual(yield* made("B", "copy", { withheldProviderInstances: [codex] }), [codex]);
    assert.deepEqual(yield* made("C", "copy", { withheldProviderInstances: [] }), []);
    // As an app asks that shows no choice.
    assert.deepEqual(yield* made("D", "copy", {}), [claude]);
    assert.deepEqual((yield* get(work!.id)).withheldProviderInstances, [claude]);
  }).pipe(open, Effect.provide(layer())),
);

it.effect("offers a new sign-in only in the profile where it is added", () =>
  Effect.gen(function* () {
    const { work, personal, settingsPath } = yield* makeProfiles("fresh");
    const { get } = yield* asked;
    const { offerOnlyToCaller } = yield* ServerSettings.ServerSettingsService;
    const own = ProviderInstanceId.make("claude_own");
    const offers = Effect.fnUntraced(function* (id: ProfileId, instanceId: ProviderInstanceId) {
      const settings = yield* get(id);
      const project = ProjectId.make("shared");
      return resolveProjectProviderInstanceEnabled(
        {
          ...settings,
          // A project both share switches it on, which must not get around the profile.
          projectSettingsOverrides: {
            [project]: { providerInstances: { [own]: { enabled: true } } },
          },
        },
        project,
        instanceId,
      );
    });
    const asPersonal = Effect.provideService(OpenProfile, personal);
    yield* offerOnlyToCaller([own]).pipe(asPersonal);
    assert.deepEqual([yield* offers(work, own), yield* offers(personal, own)], [false, true]);
    const codex = ProviderInstanceId.make("codex");
    assert.deepEqual([yield* offers(work, codex), yield* offers(personal, codex)], [true, true]);

    // Removed and added again in Work, it is Work's.
    yield* offerOnlyToCaller([own]).pipe(Effect.provideService(OpenProfile, work));
    assert.deepEqual([yield* offers(work, own), yield* offers(personal, own)], [true, false]);
    const before = yield* readFile(settingsPath);
    yield* offerOnlyToCaller([]).pipe(asPersonal);
    assert.equal(yield* readFile(settingsPath), before);
  }).pipe(open, Effect.provide(layer())),
);

it.effect("sends open apps a new profile's settings before they learn of the profile", () =>
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const profiles = yield* Profiles.Profiles;
    const told: string[] = [];
    yield* settings.streamChanges.pipe(
      Stream.runForEach(() =>
        Effect.map(settings.settingsOfEveryProfile, (all) =>
          told.push(`settings of ${all.length}`),
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    const listed = yield* Deferred.make<void>();
    yield* profiles.subscribe().pipe(
      Stream.filter((list) => list.length > 0),
      Stream.runForEach((list) => {
        told.push(`list of ${list.length}`);
        return Deferred.succeed(listed, undefined);
      }),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* profiles.update({
      _tag: "create",
      first: { name: "Work", symbol: "briefcase", color: "indigo" },
      profile: { name: "Personal", symbol: "home", color: "emerald" },
      settings: "fresh",
    });
    yield* Deferred.await(listed);
    assert.deepEqual(told, ["settings of 2", "list of 2"]);
  }).pipe(open, Effect.scoped, Effect.provide(layer())),
);
