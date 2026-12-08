/** The default home directory name, under the user's home. */
export const WEAVE_HOME_DIR_NAME = ".weave";
/** The home directory name from before the Weave rename. */
export const LEGACY_HOME_DIR_NAME = ".t3";

/**
 * Picks the default home directory name. An install from before the rename keeps using `~/.t3`
 * until `weavewing migrate-home` copies it, so its data never looks empty. `exists` receives a
 * path relative to the user's home.
 */
export function defaultHomeDirName(exists: (relativePath: string) => boolean): string {
  if (exists(WEAVE_HOME_DIR_NAME)) return WEAVE_HOME_DIR_NAME;
  if (exists(`${LEGACY_HOME_DIR_NAME}/userdata`)) return LEGACY_HOME_DIR_NAME;
  return WEAVE_HOME_DIR_NAME;
}
