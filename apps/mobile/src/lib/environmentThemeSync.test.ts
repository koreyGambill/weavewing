import type { ServerConfigProjection } from "@weave/client-runtime/state/server";
import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type EnvironmentTheme,
  type ServerConfig,
  type ServerConfigStreamEvent,
} from "@weave/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { Preferences } from "../persistence/mobile-preferences";
import {
  chooseThemeSourceEnvironment,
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

/**
 * The live config projection after some events: `themes` is what it holds (carried or this
 * connection's) and `current` whether this connection's theme event has arrived.
 */
function projection(input: {
  readonly defaultTheme?: string;
  readonly themes?: ReadonlyArray<EnvironmentTheme>;
  readonly current: boolean;
  readonly publishes?: boolean;
}): ServerConfigProjection {
  const defaultTheme = input.defaultTheme ?? "";
  const config = {
    environment: { capabilities: { environmentThemes: input.publishes ?? true } },
    providers: [],
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      defaultTheme,
      defaultThemeSetAt: defaultTheme === "" ? "" : SET_AT,
    },
    ...(input.themes === undefined ? {} : { environmentThemes: input.themes }),
  } as unknown as ServerConfig;
  return {
    config,
    latestEvent: { version: 1, type: "snapshot", config } as ServerConfigStreamEvent,
    source: "live",
    environmentThemesCurrent: input.current,
  };
}

/** Drives the sync through real atom subscriptions as the source projection changes. */
function harness(options: { readonly preferences: Preferences; readonly failedWrites?: number }) {
  const registry = AtomRegistry.make();
  const preferencesAtom = Atom.make<AsyncResult.AsyncResult<Preferences, never>>(
    AsyncResult.success(options.preferences),
  );
  const sourceAtom = Atom.make<ThemeSourceState>(themeSourceStateOf(ENVIRONMENT_ID, null));
  const writes: Array<Partial<Preferences>> = [];
  let failuresLeft = options.failedWrites ?? 0;
  const rollbacks: Array<Promise<void>> = [];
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
    show(next: ServerConfigProjection, environmentId = ENVIRONMENT_ID) {
      registry.set(sourceAtom, themeSourceStateOf(environmentId, next));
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
    sync.show(projection({ defaultTheme: "nightfall", current: false }));
    expect(sync.writes).toEqual([]);

    sync.show(projection({ defaultTheme: "nightfall", themes: [DARK_NIGHTFALL], current: true }));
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
    sync.show(projection({ themes: [LIGHT_NIGHTFALL], current: true }));
    const writesBeforeReconnect = sync.writes.length;

    // A reconnect's snapshot carries the previous connection's themes, which are not current.
    sync.show(projection({ defaultTheme: "nightfall", themes: [LIGHT_NIGHTFALL], current: false }));
    expect(sync.writes).toHaveLength(writesBeforeReconnect);

    sync.show(projection({ defaultTheme: "nightfall", themes: [DARK_NIGHTFALL], current: true }));
    expect(sync.preferences()).toMatchObject({ darkThemeId: "nightfall", themeMode: "dark" });
  });

  it("adopts a default set after a same-connection discovery snapshot", () => {
    const sync = harness({ preferences: { themeMode: "system" } });
    stops.push(sync.stop);
    // Initial snapshot and theme event, then a discovery snapshot that keeps the themes current.
    sync.show(projection({ themes: [DARK_NIGHTFALL], current: true }));
    sync.show(projection({ themes: [DARK_NIGHTFALL], current: true }));

    sync.show(projection({ defaultTheme: "nightfall", themes: [DARK_NIGHTFALL], current: true }));
    expect(sync.preferences()).toMatchObject({ darkThemeId: "nightfall", themeMode: "dark" });
  });

  it("neither paints nor adopts carried themes from a server that cannot publish them", () => {
    const sync = harness({ preferences: { themeMode: "system" } });
    stops.push(sync.stop);
    sync.show(projection({ themes: [DARK_NIGHTFALL], current: true }));
    expect(sync.registry.get(mobileEnvironmentThemesAtom)).toHaveLength(1);

    sync.show(
      projection({
        defaultTheme: "nightfall",
        themes: [DARK_NIGHTFALL],
        current: false,
        publishes: false,
      }),
    );
    expect(sync.registry.get(mobileEnvironmentThemesAtom)).toEqual([]);
    expect(sync.preferences().darkThemeId).toBeUndefined();
    expect(sync.preferences().environmentThemeCache?.themes).toEqual([]);
  });

  it("retries a failed write on the next source change, not on its rollback", async () => {
    const sync = harness({ preferences: { themeMode: "system" }, failedWrites: 4 });
    stops.push(sync.stop);
    sync.show(projection({ defaultTheme: "nightfall", themes: [DARK_NIGHTFALL], current: true }));
    expect(sync.writes).toHaveLength(1);

    await sync.rolledBack();
    expect(sync.preferences().environmentDefaultsApplied).toBeUndefined();
    expect(sync.writes).toHaveLength(1);

    sync.show(projection({ defaultTheme: "nightfall", current: false }));
    sync.show(projection({ defaultTheme: "nightfall", themes: [DARK_NIGHTFALL], current: true }));
    expect(sync.writes).toHaveLength(2);
  });
});

describe("theme source environment", () => {
  const DEAD = "env-dead" as EnvironmentId;
  const LIVE = "env-live" as EnvironmentId;
  const remote = (enabled = true) => ({ target: { _tag: "RemoteConnectionTarget" }, enabled });

  it("follows the first connected environment past a disconnected one", () => {
    const entries = [
      [DEAD, remote()],
      [LIVE, remote()],
    ] as const;
    const source = chooseThemeSourceEnvironment(entries, (id) => id === LIVE);
    expect(source).toBe(LIVE);

    // The chosen environment's published theme and default reach the device.
    const sync = harness({ preferences: { themeMode: "system" } });
    stops.push(sync.stop);
    sync.show(
      projection({ defaultTheme: "nightfall", themes: [DARK_NIGHTFALL], current: true }),
      source!,
    );
    expect(sync.registry.get(mobileEnvironmentThemesAtom).map((theme) => theme.id)).toEqual([
      "nightfall",
    ]);
    expect(sync.preferences()).toMatchObject({ darkThemeId: "nightfall", themeMode: "dark" });
  });

  it("prefers the primary connection, and falls back to the first enabled one offline", () => {
    const entries = [
      [DEAD, remote(false)],
      [LIVE, remote()],
      [
        "env-primary" as EnvironmentId,
        { target: { _tag: "PrimaryConnectionTarget" }, enabled: true },
      ],
    ] as const;
    expect(chooseThemeSourceEnvironment(entries, (id) => id === LIVE)).toBe("env-primary");
    expect(chooseThemeSourceEnvironment(entries.slice(0, 2), () => false)).toBe(LIVE);
    expect(chooseThemeSourceEnvironment(entries.slice(0, 1), () => true)).toBe(null);
  });
});
