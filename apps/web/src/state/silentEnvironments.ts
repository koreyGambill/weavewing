import { useAtomValue } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  type SupervisorConnectionState,
} from "@weave/client-runtime/connection";
import { formatRelativeElapsed } from "@weave/client-runtime/relative-time";
import type { EnvironmentId } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { isDesktopLocalConnectionTarget } from "../connection/desktopLocal";
import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";

const STORAGE_KEY = "weave:silent-environments:v1";
/** Failing this long, with the device awake and online, is never a restart or an update. */
const LONG_SILENCE_MS = 6 * 60 * 60 * 1000;
/**
 * Tries follow each other within seconds, so a longer pause means the device slept, was offline
 * or had the app closed. That time does not count, and no mark shows until a new try fails.
 */
const MAX_TRY_GAP_MS = 2 * 60 * 1000;
const SAVE_EVERY_MS = 60 * 1000;

const Silence = Schema.Struct({
  /** The first try that got no answer. */
  since: Schema.Number,
  /** How long tries failed one after another. */
  countedMs: Schema.Number,
  lastFailureAt: Schema.Number,
});
const Silences = Schema.Record(Schema.String, Silence);
type Silences = typeof Silences.Type;

/**
 * What a connection's state says about its server: a try got nothing back, the server answered,
 * even to refuse, or neither. Another server at the same address is neither.
 */
export function readTry(
  state: Pick<SupervisorConnectionState, "phase" | "lastFailure">,
): "no answer" | "answered" | null {
  if (state.phase === "connected") return "answered";
  const failure = state.lastFailure;
  if (failure === null || (state.phase !== "backoff" && state.phase !== "blocked")) return null;
  if (failure.httpStatus !== undefined) return "answered";
  switch (failure.reason) {
    case "network":
    case "timeout":
    case "endpoint-unavailable":
      return "no answer";
    case "configuration":
    case "transport":
      return null;
    default:
      return "answered";
  }
}

/** Counts one failed try. Only the time since a try shortly before it adds up. */
export function countFailedTry(silence: Silences[string] | undefined, nowMs: number) {
  if (silence === undefined) return { since: nowMs, countedMs: 0, lastFailureAt: nowMs };
  const gap = nowMs - silence.lastFailureAt;
  return {
    since: silence.since,
    countedMs: silence.countedMs + (gap >= 0 && gap <= MAX_TRY_GAP_MS ? gap : 0),
    lastFailureAt: nowMs,
  };
}

/** The mark of each server silent for long, such as "3d"; `previous` itself while none changed. */
export function silenceLabels(
  silences: Silences,
  previous: ReadonlyMap<string, string>,
  nowMs: number,
): ReadonlyMap<string, string> {
  const labels = new Map(
    Object.entries(silences).flatMap(([id, { since, countedMs, lastFailureAt }]) =>
      countedMs >= LONG_SILENCE_MS && nowMs - lastFailureAt <= MAX_TRY_GAP_MS
        ? [[id, formatRelativeElapsed(nowMs - since).value] as const]
        : [],
    ),
  );
  return labels.size === previous.size &&
    [...labels].every(([id, label]) => previous.get(id) === label)
    ? previous
    : labels;
}

const NO_LABELS: ReadonlyMap<string, string> = new Map();
const labelsAtom = Atom.make(NO_LABELS).pipe(Atom.keepAlive);

/** Every saved server the user could remove, with its connection's state. */
const connectionsAtom = Atom.make((get) => {
  const { entries, isReady } = get(environmentCatalog.catalogValueAtom);
  const connections = new Map<EnvironmentId, SupervisorConnectionState>();
  for (const [environmentId, { enabled, target }] of entries)
    // The server this app came with is not the user's to remove, so its silence is not counted.
    if (
      enabled &&
      target._tag !== "PrimaryConnectionTarget" &&
      !isDesktopLocalConnectionTarget(target)
    )
      connections.set(
        environmentId,
        AsyncResult.getOrElse(
          get(environmentCatalog.stateAtom(environmentId)),
          () => AVAILABLE_CONNECTION_STATE,
        ),
      );
  return { connections, isReady };
});

function readSaved(): Silences {
  try {
    return getLocalStorageItem(STORAGE_KEY, Silences) ?? {};
  } catch {
    return {};
  }
}

/** Notes on this device how long saved servers have not answered, across restarts of the app. */
export function startSilentEnvironmentTracking(): () => void {
  let silences = readSaved();
  let savedAt = 0;
  const seen = new Map<EnvironmentId, SupervisorConnectionState>();
  const relabel = () => {
    const previous = appAtomRegistry.get(labelsAtom);
    const labels = silenceLabels(silences, previous, Date.now());
    if (labels !== previous) appAtomRegistry.set(labelsAtom, labels);
  };
  const update = () => {
    const { connections, isReady } = appAtomRegistry.get(connectionsAtom);
    const nowMs = Date.now();
    const next = { ...silences };
    let ended = false;
    const end = (id: string) => {
      ended = ended || id in next;
      delete next[id];
    };
    if (isReady)
      for (const id of Object.keys(next)) if (!connections.has(id as EnvironmentId)) end(id);
    for (const [environmentId, state] of connections) {
      // One failed try is counted once, however often another server's change runs this.
      if (seen.get(environmentId) === state) continue;
      seen.set(environmentId, state);
      const result = readTry(state);
      if (result === "answered") end(environmentId);
      else if (result === "no answer")
        next[environmentId] = countFailedTry(next[environmentId], nowMs);
    }
    silences = next;
    if (ended || (Object.keys(next).length > 0 && nowMs - savedAt >= SAVE_EVERY_MS)) {
      savedAt = nowMs;
      try {
        setLocalStorageItem(STORAGE_KEY, next, Silences);
      } catch (error) {
        console.error("Could not save which servers stopped answering.", error);
      }
    }
    relabel();
  };
  const unsubscribe = appAtomRegistry.subscribe(connectionsAtom, update, { immediate: true });
  // Takes a mark away once tries stop, such as offline.
  const timer = window.setInterval(relabel, SAVE_EVERY_MS);
  return () => {
    unsubscribe();
    window.clearInterval(timer);
  };
}

/** Saved servers that have not answered for hours, each with for how long, such as "3d". */
export function useLongSilences(): ReadonlyMap<string, string> {
  return useAtomValue(labelsAtom);
}
