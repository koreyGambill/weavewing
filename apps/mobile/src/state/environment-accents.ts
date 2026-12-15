import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentAccentName,
  type EnvironmentAccents,
  resolveEnvironmentAccent,
  withEnvironmentAccent,
} from "@weave/client-runtime/environment-accents";
import { AsyncResult, Atom } from "effect/reactivity";

import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "./preferences";

const NO_ACCENTS: EnvironmentAccents = {};

const environmentAccentsAtom = Atom.make((get) => {
  const result = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(result)
    ? (result.value.environmentAccents ?? NO_ACCENTS)
    : NO_ACCENTS;
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:environment-accents"));

/** Accent names by environment id, as chosen on this device. */
export function useEnvironmentAccents(): EnvironmentAccents {
  return useAtomValue(environmentAccentsAtom);
}

/** The color this device gave an environment, or null when it has none. */
export function useEnvironmentAccent(environmentId: string | null) {
  const accents = useEnvironmentAccents();
  return environmentId === null ? null : resolveEnvironmentAccent(accents, environmentId);
}

/** Saves an environment's color on this device; null removes it. */
export function useSaveEnvironmentAccent() {
  const savePreferences = useAtomSet(updateMobilePreferencesAtom);
  return (environmentId: string, name: EnvironmentAccentName | null) =>
    savePreferences({
      transform: (current) => ({
        environmentAccents: withEnvironmentAccent(current.environmentAccents, environmentId, name),
      }),
    });
}
