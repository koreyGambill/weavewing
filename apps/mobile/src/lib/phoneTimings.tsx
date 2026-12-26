import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import type { EnvironmentId } from "@weave/contracts";
import { useEffect } from "react";

import { appAtomRegistry } from "../state/atom-registry";
import { serverEnvironment } from "../state/server";
import { useAppActive } from "./appState";
import { phoneTimings } from "./phoneTimings.logic";
import { rootNavigationRef } from "./rootNavigation";

const timings = phoneTimings(() => performance.now());

/** Measuring must never get in the app's way, so an error only leaves something out. */
function attempt<A>(run: () => A): A | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}

export function installPhoneTimings(): () => void {
  let stop = () => {};
  attempt(() => {
    const observer = new PerformanceObserver((list) =>
      attempt(() => list.getEntries().forEach(timings.addEntry)),
    );
    stop = () => observer.disconnect();
    observer.observe({ type: "event", durationThreshold: 100 } as PerformanceObserverInit);
    observer.observe({ type: "longtask" });
    const unsubscribe = rootNavigationRef.addListener("__unsafe_action__", timings.navigated);
    stop = () => {
      observer.disconnect();
      unsubscribe();
    };
  });
  return () => attempt(stop);
}

/**
 * Measures only while the app is in front, this thread is on screen, its server is connected and the
 * user lets that server record. When one of these ends, whatever was being measured is dropped.
 */
export function PhoneTimings(props: {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string;
  readonly connected: boolean;
  readonly loaded: "snapshot" | "resumed" | undefined;
  readonly empty: boolean;
}) {
  const { environmentId, threadKey, connected, loaded, empty } = props;
  const focused = useIsFocused();
  const active = useAppActive();
  // An older server does not have the setting.
  const allowed = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (settings) => settings?.recordPhoneTimings === true,
  );
  const measures = focused && active && connected && allowed;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- measures something outside React while the thread is on screen
  useEffect(
    () =>
      measures
        ? timings.watch(threadKey, (input) =>
            // Fails without a connection instead of waiting for one.
            attempt(() => {
              void runAtomCommand(appAtomRegistry, serverEnvironment.recordPhoneTiming, {
                environmentId,
                input,
              });
            }),
          )
        : undefined,
    [environmentId, threadKey, measures],
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- hands the server's answer to the measurement
  useEffect(() => {
    // A thread without messages has nothing to lay out.
    if (loaded)
      timings.update(threadKey, empty ? { loaded, shown: performance.now() } : { loaded });
  }, [threadKey, loaded, empty]);
  return null;
}

export function useThreadShownTiming(threadKey: string, shown: boolean) {
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- ends the measurement once the rows are laid out
  useEffect(() => {
    if (shown) timings.update(threadKey, { shown: performance.now() });
  }, [threadKey, shown]);
}
