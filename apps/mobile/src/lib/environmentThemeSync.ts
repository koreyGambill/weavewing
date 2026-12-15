import type { EnvironmentId, EnvironmentTheme, ServerSettings } from "@weave/contracts";
import type { ServerConfigProjection } from "@weave/client-runtime/state/server";
import { getThemeColorsForAppearance, type ThemeAppearance } from "@weave/shared/themePalettes";
import * as Equal from "effect/Equal";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import type { Preferences } from "../persistence/mobile-preferences";
import {
  environmentDefaultsPatch,
  mobileEnvironmentThemeDefinitions,
  mobileEnvironmentThemesAtom,
} from "./mobileEnvironmentThemes";
import {
  isMobileBuiltInThemeId,
  normalizeMobileThemeMode,
  resolveMobileThemeIds,
} from "./mobileTheme";

/**
 * The environment whose themes and default theme this device follows: the primary connection,
 * else the first enabled environment that is connected, else the first enabled one, so cached
 * themes still paint offline. Moves as environments connect and disconnect.
 */
export function chooseThemeSourceEnvironment(
  entries: Iterable<
    readonly [
      EnvironmentId,
      { readonly target: { readonly _tag: string }; readonly enabled: boolean },
    ]
  >,
  isConnected: (environmentId: EnvironmentId) => boolean,
): EnvironmentId | null {
  let firstConnected: EnvironmentId | null = null;
  let firstEnabled: EnvironmentId | null = null;
  for (const [environmentId, entry] of entries) {
    if (entry.target._tag === "PrimaryConnectionTarget") return environmentId;
    if (!entry.enabled) continue;
    firstEnabled ??= environmentId;
    if (firstConnected === null && isConnected(environmentId)) firstConnected = environmentId;
  }
  return firstConnected ?? firstEnabled;
}

/** What the theme source environment says about its themes, as far as this device knows. */
export interface ThemeSourceState {
  readonly environmentId: EnvironmentId | null;
  /** Themes to paint, possibly the previous connection's while it reconnects; null when unknown. */
  readonly displayed: ReadonlyArray<EnvironmentTheme> | null;
  /** This connection's themes and settings, once its theme event has arrived. */
  readonly current: {
    readonly themes: ReadonlyArray<EnvironmentTheme>;
    readonly settings: ServerSettings;
  } | null;
}

/**
 * Reads the source environment's config projection. A server that cannot publish themes sends
 * no theme event, so its live settings are current with an empty set, never carried themes.
 */
export function themeSourceStateOf(
  environmentId: EnvironmentId | null,
  projection: ServerConfigProjection | null,
): ThemeSourceState {
  if (environmentId === null || projection === null) {
    return { environmentId, displayed: null, current: null };
  }
  const { config } = projection;
  const publishes = config.environment.capabilities.environmentThemes === true;
  const themes = publishes ? config.environmentThemes : [];
  const displayed = themes ?? null;
  const current =
    projection.source === "live" && (projection.environmentThemesCurrent || !publishes)
      ? { themes: themes ?? [], settings: config.settings }
      : null;
  return { environmentId, displayed, current };
}

export function sameThemeSourceState(left: ThemeSourceState, right: ThemeSourceState): boolean {
  return (
    left.environmentId === right.environmentId &&
    Equal.equals(left.displayed, right.displayed) &&
    Equal.equals(left.current?.themes, right.current?.themes) &&
    Equal.equals(left.current?.settings, right.current?.settings)
  );
}

function themeAppearancesIn(themes: ReadonlyArray<EnvironmentTheme>) {
  const definitions = mobileEnvironmentThemeDefinitions(themes);
  return (themeId: string): ReadonlyArray<ThemeAppearance> => {
    if (isMobileBuiltInThemeId(themeId)) return ["light", "dark"];
    const theme = definitions.find((definition) => definition.id === themeId);
    return theme === undefined
      ? []
      : (["light", "dark"] as const).filter(
          (appearance) => getThemeColorsForAppearance(theme, appearance) !== null,
        );
  };
}

/**
 * Paints the theme source's palettes and adopts its defaults once per `weavewing theme set`. A
 * default is adopted only from this connection's theme event, never cached or carried themes. A
 * failed write's rollback triggers nothing; the next source change retries it.
 */
export function startEnvironmentThemeSync<E>(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly sourceAtom: Atom.Atom<ThemeSourceState>;
  readonly preferencesAtom: Atom.Atom<AsyncResult.AsyncResult<Preferences, E>>;
  readonly savePreferences: (patch: Partial<Preferences>) => void;
  readonly activeAppearance: () => ThemeAppearance;
}): () => void {
  const { registry } = input;
  const preferencesLoadedAtom = Atom.make((get) =>
    AsyncResult.isSuccess(get(input.preferencesAtom)),
  ).pipe(Atom.withLabel("mobile:environment-theme-sync:preferences-loaded"));

  // The cached array keeps its identity across runs, so convert each set once.
  let convertedThemes: ReadonlyArray<EnvironmentTheme> | null = null;
  let convertedDefinitions = mobileEnvironmentThemeDefinitions([]);
  const definitionsFor = (themes: ReadonlyArray<EnvironmentTheme>) => {
    if (themes !== convertedThemes) {
      convertedThemes = themes;
      convertedDefinitions = mobileEnvironmentThemeDefinitions(themes);
    }
    return convertedDefinitions;
  };

  const run = () => {
    const result = registry.get(input.preferencesAtom);
    if (!AsyncResult.isSuccess(result)) return;
    const preferences = result.value;
    const { environmentId, displayed, current } = registry.get(input.sourceAtom);
    const cache = preferences.environmentThemeCache;
    const cached =
      environmentId !== null && cache?.environmentId === environmentId ? cache.themes : null;

    const definitions = definitionsFor(displayed ?? cached ?? []);
    if (!Equal.equals(registry.get(mobileEnvironmentThemesAtom), definitions)) {
      registry.set(mobileEnvironmentThemesAtom, definitions);
    }
    if (environmentId === null || current === null) return;

    const patch: Partial<Preferences> = {};
    if (cached === null || !Equal.equals(cached, current.themes)) {
      Object.assign(patch, { environmentThemeCache: { environmentId, themes: current.themes } });
    }
    // Applied generations live in preferences, which have loaded, so nothing is reapplied.
    const applied = preferences.environmentDefaultsApplied ?? {};
    const themeMode = normalizeMobileThemeMode(preferences.themeMode);
    const defaults = environmentDefaultsPatch({
      environmentId,
      settings: current.settings,
      applied: applied[environmentId],
      themeIds: resolveMobileThemeIds(preferences),
      activeAppearance: themeMode === "system" ? input.activeAppearance() : themeMode,
      themeAppearances: themeAppearancesIn(current.themes),
    });
    if (defaults !== null) {
      const { applied: appliedHere, ...themePatch } = defaults;
      Object.assign(patch, themePatch, {
        environmentDefaultsApplied: { ...applied, [environmentId]: appliedHere },
      });
    }
    if (Object.keys(patch).length > 0) input.savePreferences(patch);
  };

  const unsubscribes = [
    registry.subscribe(input.sourceAtom, run),
    registry.subscribe(preferencesLoadedAtom, run),
  ];
  run();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
