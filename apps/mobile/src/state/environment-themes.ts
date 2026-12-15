import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type EnvironmentTheme,
  type ServerConfig,
  type ServerSettings,
} from "@weave/contracts";
import { getThemeColorsForAppearance, type ThemeAppearance } from "@weave/shared/themePalettes";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import {
  environmentDefaultsPatch,
  findMobileEnvironmentTheme,
  mobileEnvironmentThemeDefinitions,
  mobileEnvironmentThemesAtom,
} from "../lib/mobileEnvironmentThemes";
import {
  isMobileBuiltInThemeId,
  normalizeMobileThemeMode,
  resolveMobileThemeIds,
} from "../lib/mobileTheme";
import type { Preferences } from "../persistence/mobile-preferences";
import { appAtomRegistry } from "./atom-registry";
import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "./preferences";
import { serverEnvironment } from "./server";

/**
 * The environment whose published themes and default theme this device follows: the primary
 * connection, else the first enabled environment. Everything theme-related reads this one atom.
 */
export const themeSourceEnvironmentIdAtom = Atom.make((get): EnvironmentId | null => {
  const { entries } = get(environmentCatalog.catalogValueAtom);
  let firstEnabled: EnvironmentId | null = null;
  for (const [environmentId, entry] of entries) {
    if (entry.target._tag === "PrimaryConnectionTarget") return environmentId;
    if (firstEnabled === null && entry.enabled) firstEnabled = environmentId;
  }
  return firstEnabled;
}).pipe(Atom.withLabel("mobile:theme-source-environment-id"));

const themeSourceConfigAtom = Atom.make((get): ServerConfig | null => {
  const environmentId = get(themeSourceEnvironmentIdAtom);
  return environmentId === null ? null : get(serverEnvironment.configValueAtom(environmentId));
}).pipe(Atom.withLabel("mobile:theme-source-config"));

const EMPTY_ENVIRONMENT_THEMES: ReadonlyArray<EnvironmentTheme> = [];

/**
 * Null until the source environment says what it publishes: cached configs never carry themes,
 * so a capable server has none until its theme event lands. Keeps the previous array when a
 * reconnect delivers an identical one.
 */
const sourcePublishedThemesAtom = Atom.make((get): ReadonlyArray<EnvironmentTheme> | null => {
  const config = get(themeSourceConfigAtom);
  const next =
    config === null
      ? null
      : (config.environmentThemes ??
        (config.environment.capabilities.environmentThemes === true
          ? null
          : EMPTY_ENVIRONMENT_THEMES));
  const previous = Option.getOrNull(get.self<ReadonlyArray<EnvironmentTheme> | null>());
  return previous !== null && next !== null && Equal.equals(previous, next) ? previous : next;
}).pipe(Atom.withLabel("mobile:theme-source-published-themes"));

const themeSourceSettingsAtom = Atom.make(
  (get): ServerSettings => get(themeSourceConfigAtom)?.settings ?? DEFAULT_SERVER_SETTINGS,
).pipe(Atom.withLabel("mobile:theme-source-settings"));

function loadedPreferences(): Preferences | null {
  const result = appAtomRegistry.get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(result) ? result.value : null;
}

function savePreferences(patch: Partial<Preferences>): void {
  appAtomRegistry.set(updateMobilePreferencesAtom, patch);
}

// Preferences change often and the cached array keeps its identity, so convert each set once.
let convertedThemes: ReadonlyArray<EnvironmentTheme> | null = null;
let convertedDefinitions = mobileEnvironmentThemeDefinitions([]);
function definitionsFor(themes: ReadonlyArray<EnvironmentTheme>) {
  if (themes !== convertedThemes) {
    convertedThemes = themes;
    convertedDefinitions = mobileEnvironmentThemeDefinitions(themes);
  }
  return convertedDefinitions;
}

function syncEnvironmentThemes(): void {
  const preferences = loadedPreferences();
  if (preferences === null) return;
  const environmentId = appAtomRegistry.get(themeSourceEnvironmentIdAtom);
  const published = appAtomRegistry.get(sourcePublishedThemesAtom);
  const cache = preferences.environmentThemeCache;
  const themes =
    published ??
    (environmentId !== null && cache?.environmentId === environmentId ? cache.themes : []);
  const definitions = definitionsFor(themes);
  if (!Equal.equals(appAtomRegistry.get(mobileEnvironmentThemesAtom), definitions)) {
    appAtomRegistry.set(mobileEnvironmentThemesAtom, definitions);
  }
  if (
    environmentId !== null &&
    published !== null &&
    !(cache?.environmentId === environmentId && Equal.equals(cache.themes, published))
  ) {
    savePreferences({ environmentThemeCache: { environmentId, themes: published } });
  }
}

function themeAppearances(themeId: string): ReadonlyArray<ThemeAppearance> {
  if (isMobileBuiltInThemeId(themeId)) return ["light", "dark"];
  const theme = findMobileEnvironmentTheme(themeId);
  return theme === null
    ? []
    : (["light", "dark"] as const).filter(
        (appearance) => getThemeColorsForAppearance(theme, appearance) !== null,
      );
}

function adoptEnvironmentDefaults(activeAppearance: () => ThemeAppearance): void {
  // Applied generations live in preferences, so adopting before they load would reapply.
  const current = loadedPreferences();
  const environmentId = appAtomRegistry.get(themeSourceEnvironmentIdAtom);
  if (current === null || environmentId === null) return;
  const applied = current.environmentDefaultsApplied ?? {};
  const themeMode = normalizeMobileThemeMode(current.themeMode);
  const patch = environmentDefaultsPatch({
    environmentId,
    settings: appAtomRegistry.get(themeSourceSettingsAtom),
    applied: applied[environmentId],
    themeIds: resolveMobileThemeIds(current),
    activeAppearance: themeMode === "system" ? activeAppearance() : themeMode,
    themeAppearances,
  });
  if (patch === null) return;
  const { applied: appliedHere, ...themePatch } = patch;
  // The applied generation lands in the same write, so the preference change this causes
  // finds nothing new to adopt.
  savePreferences({
    ...themePatch,
    environmentDefaultsApplied: { ...applied, [environmentId]: appliedHere },
  });
}

/**
 * App-lifetime: keeps the published palettes in step with the theme source environment and
 * applies its default theme and appearance once per `weavewing theme set`, including after the
 * device reconnects.
 */
export function installEnvironmentThemes(activeAppearance: () => ThemeAppearance): () => void {
  const adopt = () => adoptEnvironmentDefaults(activeAppearance);
  const unsubscribes = [
    appAtomRegistry.subscribe(sourcePublishedThemesAtom, syncEnvironmentThemes),
    appAtomRegistry.subscribe(themeSourceEnvironmentIdAtom, syncEnvironmentThemes),
    appAtomRegistry.subscribe(mobilePreferencesAtom, syncEnvironmentThemes),
    // Subscribed after the sync so a default naming a just-published theme finds it.
    appAtomRegistry.subscribe(mobileEnvironmentThemesAtom, adopt),
    appAtomRegistry.subscribe(themeSourceSettingsAtom, adopt),
    appAtomRegistry.subscribe(mobilePreferencesAtom, adopt),
  ];
  syncEnvironmentThemes();
  adopt();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
