import { applyServerConfigProjection } from "@weave/client-runtime/state/serverConfigProjection";
import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type EnvironmentTheme,
  type ServerConfig,
  type ServerConfigStreamEvent,
} from "@weave/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { Preferences } from "../persistence/mobile-preferences";
import {
  startEnvironmentThemeSync,
  themeSourceStateOf,
  type ThemeSourceState,
} from "./environmentThemeSync";
import { mobileEnvironmentThemesAtom } from "./mobileEnvironmentThemes";

const ENVIRONMENT_ID = "env-1" as EnvironmentId;
const SET_AT = "2026-12-14T00:00:00.000Z";
const LIGHT_NIGHTFALL: EnvironmentTheme = {
  id: "nightfall",
  name: "Nightfall",
  appearance: "light",
  canvas: "#f4f1ea",
  accent: "#2f5fd0",
};
const DARK_NIGHTFALL: EnvironmentTheme = {
  id: "nightfall",
  name: "Nightfall",
  appearance: "dark",
  canvas: "#1a1b26",
  accent: "#7aa2f7",
};

function config(defaultTheme: string): ServerConfig {
  return {
    environment: { capabilities: { environmentThemes: true } },
    providers: [],
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      defaultTheme,
      defaultThemeSetAt: defaultTheme === "" ? "" : SET_AT,
    },
  } as unknown as ServerConfig;
}

const snapshot = (defaultTheme: string) =>
  ({ version: 1, type: "snapshot", config: config(defaultTheme) }) as ServerConfigStreamEvent;
const themesUpdated = (themes: ReadonlyArray<EnvironmentTheme>) =>
  ({
    version: 1,
    type: "environmentThemesUpdated",
    payload: { themes },
  }) as ServerConfigStreamEvent;

/** Drives the sync through real subscriptions, with config events applied the way a session does. */
function harness(options: { readonly preferences: Preferences; readonly failedWrites?: number }) {
  const registry = AtomRegistry.make();
  const preferencesAtom = Atom.make<AsyncResult.AsyncResult<Preferences, never>>(
    AsyncResult.success(options.preferences),
  );
  const sourceAtom = Atom.make<ThemeSourceState>(themeSourceStateOf(ENVIRONMENT_ID, null));
  const writes: Array<Partial<Preferences>> = [];
  let failuresLeft = options.failedWrites ?? 0;
  const rollbacks: Array<Promise<void>> = [];
  let projection = Option.none<Parameters<typeof themeSourceStateOf>[1] & object>();
  const preferences = () => AsyncResult.getOrThrow(registry.get(preferencesAtom));

  const stop = startEnvironmentThemeSync({
    registry,
    sourceAtom,
    preferencesAtom,
    activeAppearance: () => "light",
    savePreferences: (patch) => {
      writes.push(patch);
      const before = preferences();
      registry.set(preferencesAtom, AsyncResult.success({ ...before, ...patch }));
      // Like the store, a failed write rolls the optimistic patch back after it settles.
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        rollbacks.push(
          Promise.resolve().then(() => registry.set(preferencesAtom, AsyncResult.success(before))),
        );
      }
    },
  });
  return {
    registry,
    writes,
    preferences,
    rolledBack: () => Promise.all(rollbacks),
    receive(event: ServerConfigStreamEvent) {
      projection = applyServerConfigProjection(projection, event);
      registry.set(sourceAtom, themeSourceStateOf(ENVIRONMENT_ID, Option.getOrNull(projection)));
    },
    stop,
  };
}

let stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
});

describe("environment theme sync", () => {
  it("paints the cached palette but adopts a default only from this connection's themes", () => {
    const sync = harness({
      preferences: {
        themeMode: "system",
        environmentThemeCache: { environmentId: ENVIRONMENT_ID, themes: [LIGHT_NIGHTFALL] },
      },
    });
    stops.push(sync.stop);
    expect(sync.registry.get(mobileEnvironmentThemesAtom).map((theme) => theme.appearance)).toEqual(
      ["light"],
    );

    // The settings snapshot names the default before the replaced palette arrives.
    sync.receive(snapshot("nightfall"));
    expect(sync.writes).toEqual([]);

    sync.receive(themesUpdated([DARK_NIGHTFALL]));
    expect(sync.preferences()).toMatchObject({
      darkThemeId: "nightfall",
      themeMode: "dark",
      environmentThemeCache: { environmentId: ENVIRONMENT_ID, themes: [DARK_NIGHTFALL] },
      environmentDefaultsApplied: { [ENVIRONMENT_ID]: { theme: `nightfall@${SET_AT}` } },
    });
    expect(sync.preferences().lightThemeId).not.toBe("nightfall");
  });

  it("does not adopt against themes carried over from the previous connection", () => {
    const sync = harness({ preferences: { themeMode: "system" } });
    stops.push(sync.stop);
    sync.receive(snapshot(""));
    sync.receive(themesUpdated([LIGHT_NIGHTFALL]));
    const writesBeforeReconnect = sync.writes.length;

    sync.receive(snapshot("nightfall"));
    expect(sync.writes).toHaveLength(writesBeforeReconnect);

    sync.receive(themesUpdated([DARK_NIGHTFALL]));
    expect(sync.preferences()).toMatchObject({ darkThemeId: "nightfall", themeMode: "dark" });
  });

  it("retries a failed write on the next source change, not on its rollback", async () => {
    const sync = harness({ preferences: { themeMode: "system" }, failedWrites: 4 });
    stops.push(sync.stop);
    sync.receive(snapshot("nightfall"));
    sync.receive(themesUpdated([DARK_NIGHTFALL]));
    expect(sync.writes).toHaveLength(1);

    await sync.rolledBack();
    expect(sync.preferences().environmentDefaultsApplied).toBeUndefined();
    expect(sync.writes).toHaveLength(1);

    sync.receive(snapshot("nightfall"));
    sync.receive(themesUpdated([DARK_NIGHTFALL]));
    expect(sync.writes).toHaveLength(2);
  });
});
