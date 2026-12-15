import type { EnvironmentId } from "@weave/contracts";
import type { ThemeAppearance } from "@weave/shared/themePalettes";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import {
  chooseThemeSourceEnvironment,
  sameThemeSourceState,
  startEnvironmentThemeSync,
  themeSourceStateOf,
} from "../lib/environmentThemeSync";
import { appAtomRegistry } from "./atom-registry";
import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "./preferences";
import { serverEnvironment } from "./server";
import { workspaceConnections } from "./workspace";

/** The theme source environment; everything theme-related reads this one atom. */
export const themeSourceEnvironmentIdAtom = Atom.make((get): EnvironmentId | null => {
  const connected = new Set(
    get(workspaceConnections.environmentsAtom)
      .filter((environment) => environment.connectionState === "connected")
      .map((environment) => environment.environmentId),
  );
  return chooseThemeSourceEnvironment(
    get(environmentCatalog.catalogValueAtom).entries,
    (environmentId) => connected.has(environmentId),
  );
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
