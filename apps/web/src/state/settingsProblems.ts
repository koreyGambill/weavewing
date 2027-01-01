import {
  createSettingsNoticesAtom,
  type SettingsNotice as SharedSettingsNotice,
} from "@weave/client-runtime/state/settings-problems";
import type { EditorId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { isEnvironmentOnThisComputer } from "../connection/desktopLocal";
import { profilesAtom } from "../profiles/profiles";
import { clientHostEnvironmentAtom } from "./clientHostEnvironment";
import { environmentPresentations } from "./presentation";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";

export interface SettingsNotice extends SharedSettingsNotice {
  /** Editors that open the file in front of the user; none for a computer elsewhere. */
  readonly editors: ReadonlyArray<EditorId>;
}

export const settingsNoticesAtom: Atom.Atom<ReadonlyArray<SettingsNotice>> =
  createSettingsNoticesAtom({
    presentations: (get) => get(environmentPresentations.presentationsAtom),
    // Known for the primary computer, the only one with profiles.
    profiles: (get, environmentId) =>
      environmentId === get(primaryEnvironmentIdAtom) ? get(profilesAtom) : [],
    extend: (get, environmentId, { entry, serverConfig }, problem) => {
      const isHere =
        get(clientHostEnvironmentAtom(environmentId)) ||
        isEnvironmentOnThisComputer(entry.target, window.desktopBridge !== undefined);
      return {
        editors:
          isHere && !problem.isForbidden && !problem.isMissing
            ? (serverConfig?.availableEditors ?? [])
            : [],
      };
    },
  }).pipe(Atom.withLabel("web-settings-notices"));
