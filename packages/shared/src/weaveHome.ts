/** The default home directory name, under the user's home. */
export const WEAVE_HOME_DIR_NAME = ".weave";
/** The home directory name from before the Weave rename. */
export const LEGACY_HOME_DIR_NAME = ".t3";
/** Relative paths under the user's home that {@link defaultHomeDirName} probes. */
export const DEFAULT_HOME_CHECK_PATHS = [
  `${WEAVE_HOME_DIR_NAME}/userdata`,
  `${LEGACY_HOME_DIR_NAME}/userdata`,
] as const;

/**
 * Picks the default home directory name. An install from before the rename keeps using `~/.t3`
 * until `weavewing migrate-home` copies it, so its data never looks empty. Checks `.weave/userdata`
 * rather than bare `.weave` because WSL runtimes and SSH launch state live under `~/.weave` even
 * before migration. `exists` receives a path relative to the user's home.
 */
export function defaultHomeDirName(exists: (relativePath: string) => boolean): string {
  if (exists(`${WEAVE_HOME_DIR_NAME}/userdata`)) return WEAVE_HOME_DIR_NAME;
  if (exists(`${LEGACY_HOME_DIR_NAME}/userdata`)) return LEGACY_HOME_DIR_NAME;
  return WEAVE_HOME_DIR_NAME;
}
