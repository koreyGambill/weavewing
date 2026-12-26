import type { EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";
import { useEffect } from "react";
import { AppState } from "react-native";

import { appAtomRegistry } from "../state/atom-registry";
import { environmentSession } from "../state/session";
import { clientTimings, timingsBody } from "./clientTimings.logic";
import { randomHex } from "./uuid";

const timings = clientTimings();
let environment: EnvironmentId | null = null;

/** Sends to the server of the last opened thread. Without a connection the timings are dropped. */
function write() {
  const taken = timings.take();
  if (environment === null || taken.length === 0) return;
  const connection = Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environment)),
  );
  if (!connection?.httpAuthorization) return;
  // This address keeps them on that server; one that does not know it refuses them.
  void fetch(new URL("/api/observability/v1/local-traces", connection.httpBaseUrl).href, {
    method: "POST",
    headers: {
      authorization: `Bearer ${connection.httpAuthorization.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(timingsBody(taken, Date.now() - performance.now(), randomHex)),
  }).catch(() => undefined);
}

export const noteTap = () => timings.noteTap(performance.now());

export function installClientTimings(): () => void {
  const observer = new PerformanceObserver((list) => list.getEntries().forEach(timings.addEntry));
  observer.observe({ type: "event", durationThreshold: 100 } as PerformanceObserverInit);
  observer.observe({ type: "longtask" });
  const timer = setInterval(write, 60_000);
  const subscription = AppState.addEventListener("change", (state) => {
    if (state !== "background") return;
    timings.dropThread();
    write();
  });
  return () => {
    observer.disconnect();
    clearInterval(timer);
    subscription.remove();
  };
}

/** Times a thread from the tap that opened it until its messages are laid out. */
export function useThreadOpenTiming(
  environmentId: EnvironmentId | null,
  key: string | null,
  loaded: "full" | "resumed" | undefined,
) {
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- starts a measurement outside React when another thread is opened
  useEffect(() => {
    if (environmentId === null || key === null) return;
    // What was measured until now belongs to the server that was in use.
    if (environment !== environmentId) write();
    environment = environmentId;
    timings.openThread(key, performance.now());
    return timings.dropThread;
  }, [environmentId, key]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- hands the server's answer to the measurement
  useEffect(() => {
    if (key !== null && loaded) timings.updateThread(key, { loaded });
  }, [key, loaded]);
}

export function useThreadShownTiming(key: string, shown: boolean) {
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- ends the measurement once the rows are laid out
  useEffect(() => {
    if (shown) timings.updateThread(key, { shown: performance.now() });
  }, [key, shown]);
}
