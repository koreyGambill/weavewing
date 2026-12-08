/**
 * Environment names from before the Weave rename. Shell profiles, service env files, CI and
 * project scripts may still set or read them, so each old name keeps working.
 */
const LEGACY_PREFIXES = [
  ["VITE_T3CODE_", "VITE_WEAVE_"],
  ["T3CODE_", "WEAVE_"],
  ["T3_CODE_", "WEAVE_"],
  ["T3_", "WEAVE_"],
] as const;

/** The `WEAVE_*` name for a variable from before the rename, or undefined for any other name. */
export function weaveEnvName(legacyName: string): string | undefined {
  for (const [legacy, current] of LEGACY_PREFIXES) {
    if (legacyName.startsWith(legacy)) return `${current}${legacyName.slice(legacy.length)}`;
  }
  return undefined;
}

/**
 * Copies each legacy variable to its `WEAVE_*` name when that name is unset, so the rest of the
 * process reads only the new names. An explicitly set new name always wins.
 */
export function applyLegacyEnvAliases(env: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const current = weaveEnvName(name);
    if (current !== undefined && env[current] === undefined) env[current] = value;
  }
}
