import { ReduceMotion, useDerivedValue, withTiming } from "react-native-reanimated";

import { FLOATING_WORKING_CONTROL_COVERAGE } from "./floating-working-control";

/**
 * The room the status pill takes above the message box. It is there in one step, because the list
 * follows each step from where it last reported to be, so a growing animation leaves it behind,
 * with the newest message under the message box. Closing again can glide.
 */
export function useFloatingControlCoverage(shown: boolean) {
  return useDerivedValue<number>(
    () =>
      shown
        ? FLOATING_WORKING_CONTROL_COVERAGE
        : withTiming(0, { duration: 180, reduceMotion: ReduceMotion.System }),
    [shown],
  );
}
