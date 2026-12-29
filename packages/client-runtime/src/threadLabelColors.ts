import { ACCENT_COLORS, hashAccentKey } from "./accentColors.ts";

/**
 * The colors labels get, in the order they are given out, so the first few are the easiest to tell
 * apart. Left out are those that say something else in a thread row: the ambers (needs you), the
 * greens (new reply) and red (blocked).
 */
const LABEL_COLORS = [
  "Azure",
  "Pink",
  "Copper",
  "Violet",
  "Teal",
  "Silver",
  "Magenta",
  "Indigo",
  "Coral",
  "Blue",
  "Mauve",
  "Sand",
  "Purple",
  "Rose",
  "Cobalt",
].map((name) => ACCENT_COLORS.find((color) => color.name === name)!);

/** Color names by label, saved on each device. */
export type ThreadLabelColors = Readonly<Record<string, string>>;

/** A label's color. One not given yet falls back to a color worked out from the name. */
export function threadLabelAccent(label: string, colors: ThreadLabelColors | undefined) {
  const name = colors !== undefined && Object.hasOwn(colors, label) ? colors[label] : undefined;
  return (
    LABEL_COLORS.find((color) => color.name === name) ??
    LABEL_COLORS[hashAccentKey(`thread-label:${label}`) % LABEL_COLORS.length]!
  );
}

/**
 * Gives each label without a color the one the fewest others have. A color once given never
 * changes, also while no thread has the label. Null when every label has one.
 */
export function giveThreadLabelColors(
  labels: readonly string[],
  colors: ThreadLabelColors = {},
): ThreadLabelColors | null {
  const missing = labels.filter((label) => !Object.hasOwn(colors, label));
  if (missing.length === 0) return null;
  const given = new Map(Object.entries(colors));
  const names = LABEL_COLORS.map(({ name }) => name);
  const uses = names.map(() => 0);
  for (const name of given.values()) {
    const index = names.indexOf(name);
    if (index !== -1) uses[index]! += 1;
  }
  for (const label of missing) {
    const index = uses.indexOf(Math.min(...uses));
    uses[index]! += 1;
    given.set(label, names[index]!);
  }
  return Object.fromEntries(given);
}
