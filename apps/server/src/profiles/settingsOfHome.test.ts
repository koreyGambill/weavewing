import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  OPEN_PROFILE_HEADER,
  ProfileId,
  type ServerSettings,
  type ServerSettingsError,
  ThreadId,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Headers from "effect/http/Headers";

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
    updateSettings: () => Effect.die("Nothing changes Work here."),
    changed: Effect.void,
  });
  yield* settings.createProfileSettings(personal, "fresh");
  return settings;
}).pipe(
  Effect.provide(
    Layer.mergeAll(
      ServerConfig.layerTest(process.cwd(), { prefix: "settings-of-home-" }),
      ManagedPolicy.layerTest(),
      NodeCrypto.layer,
    ),
  ),
);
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
  }).pipe(Effect.provide(layer)),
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
  }).pipe(Effect.provide(layer)),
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
  }).pipe(Effect.provide(layer)),
);
