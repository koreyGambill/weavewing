import { ACCENT_COLORS } from "./accentColors.ts";

const ENVIRONMENT_ACCENT_NAMES = [
  "Red",
  "Orange",
  "Yellow",
  "Green",
  "Teal",
  "Cobalt",
  "Violet",
  "Pink",
] as const;

export type EnvironmentAccentName = (typeof ENVIRONMENT_ACCENT_NAMES)[number];

export interface EnvironmentAccent {
  readonly name: EnvironmentAccentName;
  readonly light: string;
  readonly dark: string;
}

/**
 * The colors a person can give an environment on this device: hues far enough apart to tell
 * machines apart at dot size, each with a shade that reads on light themes and one for dark.
 */
export const ENVIRONMENT_ACCENTS: ReadonlyArray<EnvironmentAccent> = ENVIRONMENT_ACCENT_NAMES.map(
  (name) => {
    const accent = ACCENT_COLORS.find((color) => color.name === name)!;
    return { name, light: accent.light, dark: accent.dark };
  },
);

/** Accent names by environment id, saved on each device and never synced. */
export type EnvironmentAccents = Readonly<Record<string, string>>;

/**
 * The accent this device gave an environment, or null when it has none. A name the palette no
 * longer has reads as none, so an old or hand-edited preference never paints a wrong color.
 */
export function resolveEnvironmentAccent(
  accents: EnvironmentAccents | undefined,
  environmentId: string,
): EnvironmentAccent | null {
  if (accents === undefined || !Object.hasOwn(accents, environmentId)) return null;
  const name = accents[environmentId];
  return ENVIRONMENT_ACCENTS.find((accent) => accent.name === name) ?? null;
}

/**
 * The accents with one environment's color set, or removed when `name` is null.
 *
 * @example
 * withEnvironmentAccent({}, "env-1", "Teal"); // { "env-1": "Teal" }
 * withEnvironmentAccent({ "env-1": "Teal" }, "env-1", null); // {}
 */
export function withEnvironmentAccent(
  accents: EnvironmentAccents | undefined,
  environmentId: string,
  name: EnvironmentAccentName | null,
): Record<string, string> {
  const next = { ...accents };
  if (name === null) delete next[environmentId];
  else next[environmentId] = name;
  return next;
}
