import type { ThemeDefinition } from "@weave/shared/themePalettes";
import defaultThemeVariables from "../../generated-uniwind-default-theme-variables.json";
import {
  builtInMobileThemeId,
  DEFAULT_MOBILE_THEME_ID,
  flattenThemeColor,
  getMobileThemeVariables,
  themeColorWithAlpha,
  themeColorWithContrast,
  withSecondaryEdge,
  type MobileThemeAppearance,
  type MobileThemeId,
  type MobileThemeVariables,
} from "./mobileTheme";

const defaults = defaultThemeVariables as Readonly<
  Record<MobileThemeAppearance, MobileThemeVariables>
>;

const CARD_TEXT_ROLES = [
  "--color-foreground-secondary",
  "--color-foreground-muted",
  "--color-placeholder",
  "--color-primary-text",
] as const;

// A selected row in a sidebar sits on the drawer, so it must stay visible there with its labels.
function withVisibleSelection(variables: MobileThemeVariables): MobileThemeVariables {
  const selected = themeColorWithContrast(
    flattenThemeColor(variables["--color-thread-selected"], variables["--color-drawer"]),
    flattenThemeColor(variables["--color-drawer"], variables["--color-screen"]),
    1.2,
  );
  return {
    ...variables,
    "--color-thread-selected": selected,
    "--color-thread-selected-foreground": themeColorWithContrast(
      variables["--color-thread-selected-foreground"],
      selected,
    ),
    "--color-thread-selected-foreground-muted": themeColorWithContrast(
      variables["--color-thread-selected-foreground-muted"],
      selected,
    ),
  };
}

export function getMobileThemeRuntimeVariables(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
  platform: string,
  environmentThemes: ReadonlyArray<ThemeDefinition>,
): MobileThemeVariables {
  return withSecondaryEdge(
    withVisibleSelection(platformThemeVariables(themeId, appearance, platform, environmentThemes)),
  );
}

function platformThemeVariables(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
  platform: string,
  environmentThemes: ReadonlyArray<ThemeDefinition>,
): MobileThemeVariables {
  const builtInThemeId = builtInMobileThemeId(themeId, appearance, environmentThemes);
  const usesDefaultPalette =
    builtInThemeId === DEFAULT_MOBILE_THEME_ID || builtInThemeId === "material-you";
  const variables = usesDefaultPalette
    ? defaults[appearance]
    : getMobileThemeVariables(themeId, appearance, environmentThemes);
  const frame = themeColorWithAlpha(
    variables[usesDefaultPalette ? "--color-row-hover" : "--color-drawer"],
    1,
  );
  if (platform === "ios" && usesDefaultPalette && appearance === "light") {
    return {
      ...variables,
      "--color-header": frame,
      "--color-header-foreground": variables["--color-drawer-foreground"],
      "--color-drawer": frame,
      "--color-drawer-foreground-muted": variables["--color-foreground-muted"],
    };
  }
  if (platform !== "android") return variables;

  // Android paints the drawer as the page inside a lighter frame, so dark cards lift off both.
  const screen = variables["--color-screen"];
  const groupedCard =
    appearance === "dark"
      ? themeColorWithContrast(
          variables["--color-grouped-card"],
          [screen, flattenThemeColor(frame, screen)],
          1.2,
        )
      : variables["--color-grouped-card"];
  const readableOnCard = (role: (typeof CARD_TEXT_ROLES)[number]) =>
    [role, themeColorWithContrast(variables[role], groupedCard)] as const;
  return {
    ...variables,
    ...Object.fromEntries(CARD_TEXT_ROLES.map(readableOnCard)),
    "--color-header": frame,
    "--color-header-foreground": variables["--color-drawer-foreground"],
    "--color-drawer": screen,
    "--color-grouped-card": groupedCard,
  };
}

export function tintThreadThemeVariables(
  variables: MobileThemeVariables,
  accent: string,
): MobileThemeVariables {
  const tint = themeColorWithAlpha(accent, 0.16);
  const surface = (role: keyof MobileThemeVariables) =>
    flattenThemeColor(tint, flattenThemeColor(variables[role], variables["--color-thread-canvas"]));
  const canvas = surface("--color-thread-canvas");
  const header = surface("--color-header");
  const composer = surface("--color-composer-surface");
  const card = surface("--color-card");
  const groupedCard = surface("--color-grouped-card");
  const raisedCard = surface("--color-card-alt");
  const bubble = surface("--color-user-bubble");
  const textSurfaces = [canvas, composer, card, groupedCard, raisedCard];
  return withSecondaryEdge({
    ...variables,
    "--color-screen": canvas,
    "--color-thread-canvas": canvas,
    "--color-header": header,
    "--color-header-foreground": themeColorWithContrast(
      variables["--color-header-foreground"],
      header,
    ),
    "--color-composer-panel": themeColorWithAlpha(canvas, 0.92),
    "--color-composer-surface": composer,
    "--color-card": card,
    "--color-grouped-card": groupedCard,
    "--color-card-alt": raisedCard,
    "--color-input": surface("--color-input"),
    "--color-glass-fallback": composer,
    "--color-user-bubble": bubble,
    "--color-user-bubble-foreground": themeColorWithContrast(
      variables["--color-user-bubble-foreground"],
      bubble,
    ),
    "--color-foreground": themeColorWithContrast(variables["--color-foreground"], textSurfaces),
    "--color-foreground-secondary": themeColorWithContrast(
      variables["--color-foreground-secondary"],
      textSurfaces,
    ),
    "--color-foreground-muted": themeColorWithContrast(
      variables["--color-foreground-muted"],
      textSurfaces,
    ),
    "--color-placeholder": themeColorWithContrast(variables["--color-placeholder"], composer),
    "--color-primary-text": themeColorWithContrast(accent, textSurfaces),
    "--color-md-body": themeColorWithContrast(variables["--color-md-body"], canvas),
    "--color-md-strong": themeColorWithContrast(variables["--color-md-strong"], canvas),
    "--color-md-link": themeColorWithContrast(accent, canvas),
  });
}
