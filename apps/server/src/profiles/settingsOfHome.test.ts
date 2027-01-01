import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  OPEN_PROFILE_HEADER,
  ProfileId,
  ProviderInstanceId,
  type ServerSettings,
  ServerSettingsError,
  ThreadId,
} from "@weave/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Headers from "effect/http/Headers";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { actingFor, theServer, theUser } from "./callerHome.ts";
import { OpenProfile, openProfileOf } from "./openProfile.ts";
import { as, layer, personal, setUp, start, work } from "./profiles.testkit.ts";
import { makeProfileSettings } from "./ProfileSettings.ts";

const WORK: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  defaultRuntimeMode: "approval-required",
  enableAgentBrowserAccess: false,
};
const makeSettings = Effect.gen(function* () {
  yield* setUp;
  const settings = yield* makeProfileSettings({
    getSettings: Effect.succeed(WORK),
    updateSettings: () =>
      Effect.fail(new ServerSettingsError({ settingsPath: "work", operation: "write-file" })),
    changed: Effect.void,
    problem: Effect.succeed(null),
    reread: Effect.void,
  });
  yield* settings.createProfileSettings(personal, "fresh");
  return settings;
});
/** With a folder of its own for the profiles' files, kept for the whole test. */
const services = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "settings-of-home-" }),
  ManagedPolicy.layerTest(),
  NodeCrypto.layer,
).pipe(Layer.provideMerge(layer));
/** A request from a window, as the connection reads it. */
const from = (window: ProfileId | undefined) =>
  Effect.provideService(
    OpenProfile,
    openProfileOf(Headers.fromInput(window === undefined ? {} : { [OPEN_PROFILE_HEADER]: window })),
  );

it.effect("runs every thread with the settings of the profile it lives in", () =>
  Effect.gen(function* () {
    const settings = yield* makeSettings;
    const store = yield* ProjectionStoreV2;
    const modeIn = (home: ProfileId | undefined) =>
      home === personal ? "full-access" : "approval-required";

    const homes: Array<ProfileId | undefined> = [undefined, work, personal];
    for (const asked of homes)
      for (const window of homes) {
        // What a launch does: the draft's own home, else the window's, else the first profile.
        const home = asked ?? window;
        const id = yield* start(
          `${asked}:${window}`,
          home === undefined ? {} : { homeProfileId: home },
        );
        const { homeProfileId } = yield* store.getThread(id);
        assert.equal(homeProfileId, home === personal ? personal : undefined);
        // Whatever window looks at it, and whoever its agent starts.
        const read = settings.settingsOfThread(id);
        for (const looking of homes)
          assert.equal((yield* read.pipe(from(looking))).defaultRuntimeMode, modeIn(homeProfileId));
        const helper = yield* start(`helper:${id}`, { homeProfileId: window ?? work }).pipe(
          as({ thread: id }),
        );
        const helperHome = (yield* store.getThread(helper)).homeProfileId;
        assert.equal(helperHome, homeProfileId);
        assert.equal(
          (yield* settings.settingsOfThread(helper)).defaultRuntimeMode,
          modeIn(homeProfileId),
        );
        assert.equal(
          (yield* settings.settingsOfCaller.pipe(as({ thread: id }), from(window)))
            .defaultRuntimeMode,
          modeIn(homeProfileId),
        );
      }
    const byThread = yield* settings.settingsByThread;
    assert.equal(byThread(ThreadId.make("undefined:undefined"))?.defaultRuntimeMode, modeIn(work));
    assert.equal(byThread(ThreadId.make(`${personal}:${work}`))?.defaultRuntimeMode, "full-access");
  }).pipe(Effect.provide(services)),
);

it.effect("starts what names no thread in the window's profile, with that profile's settings", () =>
  Effect.gen(function* () {
    const settings = yield* makeSettings;
    const asked = (window: ProfileId | undefined) =>
      Effect.all([settings.homeOfCaller, settings.settingsOfCaller]).pipe(
        actingFor(theUser),
        from(window),
        Effect.map(([home, { defaultRuntimeMode }]) => [home, defaultRuntimeMode]),
      );
    assert.deepEqual(yield* asked(personal), [personal, "full-access"]);
    assert.deepEqual(yield* asked(work), [undefined, "approval-required"]);
    // The phone and older apps never say it: home and settings are the first profile's together.
    assert.deepEqual(yield* asked(undefined), [undefined, "approval-required"]);
  }).pipe(Effect.provide(services)),
);

it.effect("refuses a profile or thread that does not exist instead of taking the first's", () =>
  Effect.gen(function* () {
    const settings = yield* makeSettings;
    const gone = ProfileId.make("gone");
    const reads: ReadonlyArray<Effect.Effect<unknown, ServerSettingsError>> = [
      settings.settingsOfCaller.pipe(actingFor(theUser), from(gone)),
      settings.homeOfCaller.pipe(actingFor(theUser), from(gone)),
      settings.settingsOfHome({ homeProfileId: gone }),
      settings.settingsOfThread(ThreadId.make("gone")),
      // The server's own work must name whose settings it wants.
      settings.settingsOfCaller.pipe(actingFor(theServer("goes through everything"))),
    ];
    for (const read of reads)
      assert.equal((yield* Effect.flip(Effect.asVoid(read))).operation, "find-profile");
    yield* Effect.flip(start("lost", { homeProfileId: gone }));
    const store = yield* ProjectionStoreV2;
    yield* Effect.flip(store.getThread(ThreadId.make("lost")));
  }).pipe(Effect.provide(services)),
);

it.effect("asks the thread's profile about an account, and says why it refuses", () =>
  Effect.gen(function* () {
    const settings = yield* makeSettings;
    const codex = ProviderInstanceId.make("codex");
    yield* settings.updateProfileSettings(personal, { withheldProviderInstances: [codex] });
    const id = yield* start("trip", { homeProfileId: personal });
    assert.equal(yield* settings.signInRefusal({ threadId: id }, codex), "not-offered");
    assert.equal(yield* settings.signInRefusal({ homeProfileId: personal }, codex), "not-offered");
    assert.isNull(yield* settings.signInRefusal({ homeProfileId: undefined }, codex));
    assert.equal(
      yield* settings.signInRefusal({ homeProfileId: ProfileId.make("gone") }, codex),
      "unreadable",
    );
  }).pipe(Effect.provide(services)),
);

it.effect("sends private words only with a named profile, and refuses a name it can't read", () =>
  Effect.gen(function* () {
    const settings = yield* makeSettings;
    const named = (window: ProfileId | undefined) =>
      settings.namedHomeOfCaller.pipe(actingFor(theUser), from(window));
    assert.equal(yield* named(personal), personal);
    assert.isUndefined(yield* named(work));
    assert.equal((yield* Effect.flip(named(undefined))).operation, "find-profile");
    const broken = settings.settingsOfCaller.pipe(
      actingFor(theUser),
      Effect.provideService(
        OpenProfile,
        openProfileOf(Headers.fromInput({ [OPEN_PROFILE_HEADER]: " " })),
      ),
    );
    assert.equal((yield* Effect.flip(broken)).operation, "find-profile");
  }).pipe(Effect.provide(services)),
);

it.effect("saves a change with a part for the computer as a whole, or not at all", () =>
  Effect.gen(function* () {
    const settings = yield* makeSettings;
    // As a full disk would: the computer's part can't be saved.
    yield* settings
      .updateProfileSettings(personal, { enableDeviceSupport: true, enableAgentDeviceAccess: true })
      .pipe(Effect.flip);
    const { enableAgentDeviceAccess } = yield* settings.settingsOfHome({ homeProfileId: personal });
    assert.isFalse(enableAgentDeviceAccess);
    yield* settings.updateProfileSettings(personal, { enableAgentDeviceAccess: true });
    assert.isTrue(
      (yield* settings.settingsOfHome({ homeProfileId: personal })).enableAgentDeviceAccess,
    );
  }).pipe(Effect.provide(services)),
);

it.live("creates a profile while another window saves settings, without a standstill", () =>
  Effect.gen(function* () {
    const settings = yield* makeSettings;
    const sql = yield* SqlClient.SqlClient;
    const holdsWriter = yield* Deferred.make<void>();
    const saveWaits = yield* Deferred.make<void>();
    const creating = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE profiles SET sort_order = sort_order`;
          yield* Deferred.succeed(holdsWriter, undefined);
          yield* Deferred.await(saveWaits);
          yield* settings.createProfileSettings(ProfileId.make("garden"), "fresh");
        }),
      )
      .pipe(Effect.forkScoped);
    yield* Deferred.await(holdsWriter);
    const saving = yield* settings
      .updateProfileSettings(personal, { branchNamePrefix: "me/" })
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.succeed(saveWaits, undefined);
    yield* Effect.all([Fiber.join(creating), Fiber.join(saving)]).pipe(Effect.timeout("5 seconds"));
  }).pipe(Effect.scoped, Effect.provide(services)),
);
