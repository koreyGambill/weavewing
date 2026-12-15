import type { EnvironmentTheme } from "@weave/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { appAtomRegistry } from "../state/atom-registry";
import {
  environmentDefaultsPatch,
  mobileEnvironmentThemeDefinitions,
  mobileEnvironmentThemesAtom,
} from "./mobileEnvironmentThemes";
import {
  DEFAULT_MOBILE_THEME_ID,
  getMobileThemePreviewColors,
  getMobileThemeVariables,
  isMobileThemeId,
  paintedMobileThemeId,
  resolveMobileThemeIds,
} from "./mobileTheme";
import { getMobileUniwindThemeName } from "./mobileThemeRuntime";
import { getMobileThemeRuntimeVariables } from "./mobileThemeVariables";

const NIGHTFALL: EnvironmentTheme = {
  id: "nightfall",
  name: "Nightfall",
  appearance: "dark",
  canvas: "#1a1b26",
  accent: "#7aa2f7",
  css: "[data-chat-header] { height: 80px; }",
};

function publish(themes: ReadonlyArray<EnvironmentTheme>) {
  appAtomRegistry.set(mobileEnvironmentThemesAtom, mobileEnvironmentThemeDefinitions(themes));
}

afterEach(() => publish([]));

describe("published environment themes on mobile", () => {
  it("paints a selected published theme from its palette", () => {
    publish([NIGHTFALL]);

    const variables = getMobileThemeVariables("nightfall", "dark");
    expect(variables["--color-screen"]).toBe("#1a1b26");
    expect(variables).not.toEqual(getMobileThemeVariables(DEFAULT_MOBILE_THEME_ID, "dark"));
    expect(getMobileThemeRuntimeVariables("nightfall", "dark", "ios")["--color-screen"]).toBe(
      "#1a1b26",
    );
    expect(getMobileThemePreviewColors("nightfall", "dark").canvas).toBe("#1a1b26");
    expect(getMobileUniwindThemeName("nightfall", "dark")).toBe("dark");
    expect(paintedMobileThemeId("nightfall", "dark")).toBe("nightfall");
  });

  it("follows the palette when the server updates the theme", () => {
    publish([NIGHTFALL]);
    publish([{ ...NIGHTFALL, canvas: "#000000" }]);

    expect(getMobileThemeVariables("nightfall", "dark")["--color-screen"]).toBe("#000000");
  });

  it("falls back to the standard theme when the server stops publishing it", () => {
    publish([NIGHTFALL]);
    publish([]);

    expect(paintedMobileThemeId("nightfall", "dark")).toBe(DEFAULT_MOBILE_THEME_ID);
    expect(getMobileThemeVariables("nightfall", "dark")).toEqual(
      getMobileThemeVariables(DEFAULT_MOBILE_THEME_ID, "dark"),
    );
    expect(getMobileThemeRuntimeVariables("nightfall", "dark", "android")).toEqual(
      getMobileThemeRuntimeVariables(DEFAULT_MOBILE_THEME_ID, "dark", "android"),
    );
  });

  it("paints the standard theme in an appearance the published theme lacks", () => {
    publish([NIGHTFALL]);

    expect(paintedMobileThemeId("nightfall", "light")).toBe(DEFAULT_MOBILE_THEME_ID);
    expect(getMobileUniwindThemeName("nightfall", "light")).toBe("light");
  });

  it("drops published themes that would take over a mobile theme id", () => {
    const definitions = mobileEnvironmentThemeDefinitions(
      ["weave", "material-you", "grove", "nightfall"].map((id) => ({ ...NIGHTFALL, id })),
    );

    expect(definitions.map((theme) => theme.id)).toEqual(["nightfall"]);
  });

  it("keeps a stored published theme id while it is not offered", () => {
    expect(isMobileThemeId("nightfall")).toBe(true);
    expect(isMobileThemeId("Not a theme")).toBe(false);
    expect(isMobileThemeId("material-you")).toBe(true);
    expect(resolveMobileThemeIds({ lightThemeId: "nightfall", darkThemeId: "Bad!" })).toEqual({
      light: "nightfall",
      dark: DEFAULT_MOBILE_THEME_ID,
    });
  });
});

describe("environment default theme adoption", () => {
  const SET_AT = "2026-12-01T00:00:00.000Z";
  const base: Parameters<typeof environmentDefaultsPatch>[0] = {
    environmentId: "env-1",
    settings: {
      defaultTheme: "nightfall",
      defaultThemeSetAt: SET_AT,
      defaultAppearance: "",
      defaultAppearanceSetAt: "",
    },
    applied: undefined,
    themeIds: { light: DEFAULT_MOBILE_THEME_ID, dark: DEFAULT_MOBILE_THEME_ID },
    activeAppearance: "light",
    themeAppearances: () => ["light", "dark"],
  };
  const appearanceOnly = {
    defaultTheme: "",
    defaultThemeSetAt: "",
    defaultAppearance: "system",
    defaultAppearanceSetAt: SET_AT,
  } as const;

  it("applies the default to both appearances once per generation", () => {
    const patch = environmentDefaultsPatch(base);
    expect(patch).toEqual({
      lightThemeId: "nightfall",
      darkThemeId: "nightfall",
      themeId: "nightfall",
      applied: { theme: `nightfall@${SET_AT}` },
    });

    // A theme chosen afterward sticks until the next `theme set`.
    expect(
      environmentDefaultsPatch({
        ...base,
        applied: patch!.applied,
        themeIds: { light: "grove", dark: "grove" },
      }),
    ).toBe(null);
    expect(
      environmentDefaultsPatch({
        ...base,
        applied: patch!.applied,
        settings: { ...base.settings, defaultThemeSetAt: "2026-12-02T00:00:00.000Z" },
      })?.lightThemeId,
    ).toBe("nightfall");
  });

  it("waits until the default theme is published", () => {
    expect(environmentDefaultsPatch({ ...base, themeAppearances: () => [] })).toBe(null);
  });

  it("sets a single-appearance default's slot and switches to its appearance", () => {
    expect(environmentDefaultsPatch({ ...base, themeAppearances: () => ["dark"] })).toEqual({
      lightThemeId: DEFAULT_MOBILE_THEME_ID,
      darkThemeId: "nightfall",
      themeId: "nightfall",
      themeMode: "dark",
      applied: { theme: `nightfall@${SET_AT}` },
    });
  });

  it("applies the default appearance once, after the theme's own mode", () => {
    const patch = environmentDefaultsPatch({
      ...base,
      settings: appearanceOnly,
    });
    expect(patch).toEqual({ themeMode: "system", applied: { appearance: `system@${SET_AT}` } });
    expect(
      environmentDefaultsPatch({
        ...base,
        settings: appearanceOnly,
        applied: patch!.applied,
      }),
    ).toBe(null);
  });

  it("does nothing without a theme source environment", () => {
    expect(environmentDefaultsPatch({ ...base, environmentId: null })).toBe(null);
  });
});
