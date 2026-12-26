import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  giveThreadLabelColors,
  type ThreadLabelColors,
} from "@weave/client-runtime/thread-label-colors";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect } from "react";

import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "./preferences";

const NO_COLORS: ThreadLabelColors = {};

/** Null until the preferences have loaded, so nothing is given a color it may already have. */
const threadLabelColorsAtom = Atom.make((get) => {
  const result = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(result) ? (result.value.threadLabelColors ?? NO_COLORS) : null;
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:thread-label-colors"));

export function useThreadLabelColors(): ThreadLabelColors {
  return useAtomValue(threadLabelColorsAtom) ?? NO_COLORS;
}

/** Gives labels seen for the first time a color of their own, and saves it on this device. */
export function useKeepThreadLabelColors(labels: readonly string[]) {
  const colors = useAtomValue(threadLabelColorsAtom);
  const savePreferences = useAtomSet(updateMobilePreferencesAtom);
  const missing = colors !== null && giveThreadLabelColors(labels, colors) !== null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- saves to the device's preferences what threads from the server bring in
  useEffect(() => {
    if (!missing) return;
    savePreferences({
      transform: (current) => {
        const threadLabelColors = giveThreadLabelColors(labels, current.threadLabelColors);
        return threadLabelColors === null ? {} : { threadLabelColors };
      },
    });
  }, [missing, labels, savePreferences]);
}
