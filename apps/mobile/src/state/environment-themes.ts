import type { EnvironmentId } from "@weave/contracts";
import type { ThemeAppearance } from "@weave/shared/themePalettes";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import {
  sameThemeSourceState,
  startEnvironmentThemeSync,
  themeSourceStateOf,
} from "../lib/environmentThemeSync";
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

const themeSourceStateAtom = Atom.make((get) => {
  const environmentId = get(themeSourceEnvironmentIdAtom);
  const projection =
    environmentId === null
      ? null
      : AsyncResult.getOrElse(
          get(serverEnvironment.configProjection({ environmentId, input: {} })),
          () => null,
        );
  return themeSourceStateOf(environmentId, projection);
}).pipe(Atom.withEquality(sameThemeSourceState), Atom.withLabel("mobile:theme-source-state"));

/**
 * App-lifetime: keeps the published palettes in step with the theme source environment and
 * applies its default theme and appearance once per `weavewing theme set`, including after the
 * device reconnects.
 */
export function installEnvironmentThemes(activeAppearance: () => ThemeAppearance): () => void {
  return startEnvironmentThemeSync({
    registry: appAtomRegistry,
    sourceAtom: themeSourceStateAtom,
    preferencesAtom: mobilePreferencesAtom,
    savePreferences: (patch) => appAtomRegistry.set(updateMobilePreferencesAtom, patch),
    activeAppearance,
  });
}
