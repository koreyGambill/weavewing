import { converter } from "culori/fn";
import { describe, expect, it } from "vite-plus/test";
import { themeContrastRatio } from "@weave/shared/themeColors";

import "~/index.css";
import { refreshTheme, setMainViewThemeOverride } from "./hooks/useTheme";
import {
  getStandardPaintedThemeColors,
  getThemeColorVariable,
  THEME_COLOR_ROLES,
} from "./themePalette";

const toRgb = converter("rgb");

function paintedChannels(variable: string, canvas: readonly number[] = [0, 0, 0]): number[] {
  const probe = document.createElement("div");
  probe.style.backgroundColor = `var(${variable})`;
  document.body.append(probe);
  try {
    const color = toRgb(getComputedStyle(probe).backgroundColor)!;
    const alpha = color.alpha ?? 1;
    return [color.r, color.g, color.b].map(
      (channel, index) => (channel * alpha + (canvas[index]! / 255) * (1 - alpha)) * 255,
    );
  } finally {
    probe.remove();
  }
}

describe("standard painted theme colors", () => {
  it("match the chip surfaces index.css paints", () => {
    const root = document.documentElement;
    try {
      for (const appearance of ["light", "dark"] as const) {
        root.classList.toggle("dark", appearance === "dark");
        const colors = getStandardPaintedThemeColors(appearance);
        const canvas = paintedChannels("--background");
        for (const [variable, role] of [
          ["--background", "canvas"],
          ["--card", "surface"],
          ["--surface-raised", "surfaceRaised"],
          ["--message-surface", "messageSurface"],
        ] as const) {
          const expected = toRgb(colors[role])!;
          const painted = paintedChannels(variable, canvas);
          [expected.r, expected.g, expected.b].forEach((channel, index) => {
            expect(Math.abs(channel * 255 - painted[index]!), `${appearance} ${role}`).toBeLessThan(
              1.5,
            );
          });
        }
      }
    } finally {
      root.classList.remove("dark");
    }
  });
});

it("restores the app palette after leaving a computer with its own theme", () => {
  const root = document.documentElement;
  refreshTheme();
  const appPalette = root.dataset.themeId;
  try {
    setMainViewThemeOverride("ocean");
    expect(root.dataset.themeId).toBe("ocean");
    setMainViewThemeOverride("grove");
    expect(root.dataset.themeId).toBe("grove");
    setMainViewThemeOverride(undefined);
    expect(root.dataset.themeId).toBe(appPalette);
  } finally {
    setMainViewThemeOverride(undefined);
  }
});

it.each([
  ["light", "dark"],
  ["dark", "light"],
] as const)("keeps %s tile text and controls readable in a %s workspace", (scheme, workspace) => {
  const root = document.documentElement;
  const previousDark = root.classList.contains("dark");
  const tile = document.createElement("section");
  using _scope = {
    [Symbol.dispose]: () => {
      tile.remove();
      root.classList.toggle("dark", previousDark);
    },
  };
  root.classList.toggle("dark", workspace === "dark");
  tile.dataset.tileTheme = "sample";
  tile.className = "bg-background";
  tile.style.colorScheme = scheme;
  const palette = getStandardPaintedThemeColors(scheme);
  for (const role of THEME_COLOR_ROLES) {
    tile.style.setProperty(getThemeColorVariable(role), palette[role]);
  }
  tile.innerHTML = `
    <p>Inherited body text</p>
    <p class="text-foreground">body text</p>
    <p class="text-muted-foreground">muted text</p>
    <button role="tab" class="text-muted-foreground">Files</button>
    <svg class="text-icon-muted" stroke="currentColor"><path d="M0 0h10v10" /></svg>
  `;
  document.body.append(tile);
  const background = toRgb(getComputedStyle(tile).backgroundColor)!;
  const rgb = ({ r, g, b }: typeof background) => ({ r: r * 255, g: g * 255, b: b * 255 });
  for (const element of tile.children) {
    const style = getComputedStyle(element);
    const color = element.tagName === "svg" ? style.stroke : style.color;
    expect(
      themeContrastRatio(rgb(toRgb(color)!), rgb(background)),
      element.outerHTML,
    ).toBeGreaterThanOrEqual(4.5);
  }
});
