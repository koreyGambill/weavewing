import type { EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";
import { useEffect } from "react";
import { AppState } from "react-native";

import { appAtomRegistry } from "../state/atom-registry";
import { serverEnvironment } from "../state/server";
import { environmentSession } from "../state/session";
import { clientTimings, timingsBody } from "./clientTimings.logic";
import { randomHex } from "./uuid";

const timings = clientTimings<EnvironmentId>();

/** Measuring must never get in the app's way, so an error only leaves something out. */
function attempt<A>(run: () => A): A | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}

/** Off unless the user turned it on for that server; an older server does not have the setting. */
const records = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.recordPhoneTimings ===
  true;

/** Sends each server its own timings. They are dropped when it is not connected or stopped recording. */
function write() {
  for (const { server, timings: taken } of timings.take()) {
    const connection = Option.getOrNull(
      appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(server)),
    );
    if (!connection?.httpAuthorization || !records(server)) continue;
    // This address only writes to that server's trace file; it never forwards.
    void fetch(new URL("/api/observability/v1/local-traces", connection.httpBaseUrl).href, {
      method: "POST",
      headers: {
        authorization: `Bearer ${connection.httpAuthorization.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(timingsBody(taken, Date.now() - performance.now(), randomHex)),
    }).catch(() => undefined);
  }
}

export const noteTap = () => timings.noteTap(performance.now());

function start() {
  const observer = new PerformanceObserver((list) =>
    attempt(() => list.getEntries().forEach(timings.addEntry)),
  );
  observer.observe({ type: "event", durationThreshold: 100 } as PerformanceObserverInit);
  observer.observe({ type: "longtask" });
  const timer = setInterval(() => attempt(write), 60_000);
  const subscription = AppState.addEventListener("change", (state) => {
    if (state !== "background") return;
    timings.interrupt();
    attempt(write);
  });
  return () => {
    observer.disconnect();
    clearInterval(timer);
    subscription.remove();
  };
}

export const installClientTimings = (): (() => void) => attempt(start) ?? (() => undefined);

/** Times a thread from the tap that opened it until its messages are laid out. */
export function useThreadOpenTiming(
  environmentId: EnvironmentId | null,
  key: string | null,
  loaded: "full" | "resumed" | undefined,
) {
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- starts a measurement outside React when another thread is opened
  useEffect(() => {
    if (environmentId === null || key === null) return;
    const server = attempt(() => records(environmentId)) ? environmentId : null;
    timings.openThread(server, key, performance.now());
    return () => timings.closeThread(key);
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
