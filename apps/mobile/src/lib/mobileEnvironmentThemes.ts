import { type EnvironmentTheme, EnvironmentThemeId, type ServerSettings } from "@weave/contracts";
import {
  defaultThemeToApply,
  publishedThemeDefinitions,
  themeSetsOwnMode,
} from "@weave/shared/environmentThemes";
import {
  getThemeColorsForAppearance,
  MOBILE_THEME_IDS,
  RESERVED_THEME_IDS,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeDefinition,
} from "@weave/shared/themePalettes";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../state/atom-registry";

const MOBILE_OWN_THEME_IDS: ReadonlySet<string> = new Set([...MOBILE_THEME_IDS, "material-you"]);
const isEnvironmentThemeId = Schema.is(EnvironmentThemeId);

/** Ids mobile resolves to its own themes, so a published theme cannot take them over. */
export function isMobileReservedThemeId(themeId: string): boolean {
  return RESERVED_THEME_IDS.has(themeId) || MOBILE_OWN_THEME_IDS.has(themeId);
}

/** True for an id a published environment theme can have on mobile. */
export function isMobileEnvironmentThemeId(themeId: string): boolean {
  return isEnvironmentThemeId(themeId) && !isMobileReservedThemeId(themeId);
}

/** Published themes as mobile palettes. Custom CSS is carried but never painted on mobile. */
export function mobileEnvironmentThemeDefinitions(
  themes: ReadonlyArray<EnvironmentTheme>,
): ReadonlyArray<ThemeDefinition> {
  return publishedThemeDefinitions(themes, isMobileReservedThemeId);
}

/**
 * Palettes the theme source environment publishes, or its last published set while it connects.
 * The environment theme sync is the only writer; theme lookups read it outside React.
 */
export const mobileEnvironmentThemesAtom = Atom.make<ReadonlyArray<ThemeDefinition>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:environment-themes"),
);

export function findMobileEnvironmentTheme(themeId: string): ThemeDefinition | null {
  return (
    appAtomRegistry.get(mobileEnvironmentThemesAtom).find((theme) => theme.id === themeId) ?? null
  );
}

/** The published palette for one appearance, or null when the theme has none for it. */
export function mobileEnvironmentThemeColors(
  themeId: string,
  appearance: ThemeAppearance,
): ThemeColors | null {
  const theme = findMobileEnvironmentTheme(themeId);
  return theme ? getThemeColorsForAppearance(theme, appearance) : null;
}

/** Generations of an environment's default theme and appearance this device already applied. */
export interface AppliedEnvironmentDefaults {
  readonly theme?: string;
  readonly appearance?: string;
}

type ThemeSlots = Readonly<Record<ThemeAppearance, string>>;

interface EnvironmentDefaultsPatch {
  readonly lightThemeId?: string;
  readonly darkThemeId?: string;
  readonly themeId?: string;
  readonly themeMode?: ThemeAppearance | "system";
  readonly applied: AppliedEnvironmentDefaults;
}

/**
 * What adopting the environment's defaults changes, or null when nothing is new. Like web, each
 * `weavewing theme set` applies once: a theme chosen afterward sticks until the next one. A theme
 * that does not resolve yet is retried when the published set changes.
 */
export function environmentDefaultsPatch(input: {
  readonly environmentId: string | null;
  readonly settings: Pick<
    ServerSettings,
    "defaultTheme" | "defaultThemeSetAt" | "defaultAppearance" | "defaultAppearanceSetAt"
  >;
  readonly applied: AppliedEnvironmentDefaults | undefined;
  readonly themeIds: ThemeSlots;
  readonly activeAppearance: ThemeAppearance;
  /** The appearances a theme id paints on this device; empty when it does not resolve. */
  readonly themeAppearances: (themeId: string) => ReadonlyArray<ThemeAppearance>;
}): EnvironmentDefaultsPatch | null {
  const { settings } = input;
  const themeAppearances = input.themeAppearances(settings.defaultTheme);
  const themeGeneration = defaultThemeToApply({
    environmentId: input.environmentId,
    defaultTheme: settings.defaultTheme,
    defaultThemeSetAt: settings.defaultThemeSetAt,
    appliedGeneration: input.applied?.theme ?? null,
    resolves: themeAppearances.length > 0,
  });
  const appearanceGeneration = defaultThemeToApply({
    environmentId: input.environmentId,
    defaultTheme: settings.defaultAppearance,
    defaultThemeSetAt: settings.defaultAppearanceSetAt,
    appliedGeneration: input.applied?.appearance ?? null,
    resolves: true,
  });
  if (themeGeneration === null && appearanceGeneration === null) return null;

  let themeIds = input.themeIds;
  let themeMode: EnvironmentDefaultsPatch["themeMode"];
  if (themeGeneration !== null) {
    const [only] = themeAppearances.length === 1 ? themeAppearances : [];
    themeIds =
      only === undefined
        ? { light: settings.defaultTheme, dark: settings.defaultTheme }
        : { ...themeIds, [only]: settings.defaultTheme };
    if (only !== undefined && themeSetsOwnMode(settings)) themeMode = only;
  }
  if (appearanceGeneration !== null && settings.defaultAppearance !== "") {
    themeMode = settings.defaultAppearance;
  }
  const activeAppearance =
    themeMode === "light" || themeMode === "dark" ? themeMode : input.activeAppearance;
  return {
    ...(themeGeneration === null
      ? {}
      : {
          lightThemeId: themeIds.light,
          darkThemeId: themeIds.dark,
          themeId: themeIds[activeAppearance],
        }),
    ...(themeMode === undefined ? {} : { themeMode }),
    applied: {
      ...input.applied,
      ...(themeGeneration === null ? {} : { theme: themeGeneration }),
      ...(appearanceGeneration === null ? {} : { appearance: appearanceGeneration }),
    },
  };
}
