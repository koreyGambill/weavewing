import { useAtomValue } from "@effect/atom-react";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { formatRelativeElapsed } from "@weave/client-runtime/relative-time";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { isDesktopLocalConnectionTarget } from "../connection/desktopLocal";
import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";
import { useNowMinute } from "../hooks/useNowMinute";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { type EnvironmentPresentation, environmentsAtom } from "./environments";

const STORAGE_KEY = "weave:silent-environments:v1";
/** Long enough that a restart, an update or a short sleep never reads as gone. */
const LONG_SILENCE_MS = 6 * 60 * 60 * 1000;

const SilentSince = Schema.Record(Schema.String, Schema.Number);
type SilentSince = typeof SilentSince.Type;

type Environment = Pick<EnvironmentPresentation, "environmentId" | "connection"> & {
  readonly entry: Pick<EnvironmentPresentation["entry"], "enabled" | "target">;
};

/** The server this app came with is not the user's to remove, so its silence is not tracked. */
const isRemovable = ({ entry: { target } }: Environment) =>
  target._tag !== "PrimaryConnectionTarget" && !isDesktopLocalConnectionTarget(target);

/** Reached the network and got nothing back; being offline or on a first attempt says nothing yet. */
const isUnanswered = ({ connection, entry }: Environment) =>
  entry.enabled && connection.phase === "reconnecting" && connection.error !== null;

/** Any answer ends a silence, a refusal included. "error" is left out: another server can cause it. */
const endsSilence = ({ connection, entry }: Environment) =>
  !entry.enabled ||
  connection.phase === "connected" ||
  connection.phase === "session-expired" ||
  connection.phase === "unsupported";

/** Since when each server has not answered this app; returns `held` itself when nothing changed. */
export function trackSilence(
  held: SilentSince,
  environments: ReadonlyArray<Environment>,
  /** Every saved server, or null while they load. */
  savedIds: ReadonlySet<string> | null,
  nowMs: number,
): SilentSince {
  const next = new Map(Object.entries(held));
  if (savedIds !== null) for (const id of next.keys()) if (!savedIds.has(id)) next.delete(id);
  for (const environment of environments) {
    const { environmentId } = environment;
    if (!isRemovable(environment) || endsSilence(environment)) next.delete(environmentId);
    else if (isUnanswered(environment) && !next.has(environmentId)) next.set(environmentId, nowMs);
  }
  const unchanged =
    next.size === Object.keys(held).length && [...next].every(([id, since]) => held[id] === since);
  return unchanged ? held : Object.fromEntries(next);
}

/**
 * Servers that failed since this app started and have not answered since. A retry on focus starts
 * over as a first attempt, so the current phase alone would make the mark flicker.
 */
export function trackFailing(
  failing: ReadonlySet<string>,
  environments: ReadonlyArray<Environment>,
): ReadonlySet<string> {
  return new Set(
    environments
      .filter(
        (environment) =>
          !endsSilence(environment) &&
          (failing.has(environment.environmentId) ||
            isUnanswered(environment) ||
            environment.connection.phase === "error"),
      )
      .map(({ environmentId }) => environmentId),
  );
}

/** How long each failing server has been silent, once that is long. */
export function longSilences(
  held: SilentSince,
  failing: ReadonlySet<string>,
  nowMs: number,
): ReadonlyMap<string, string> {
  return new Map(
    Object.entries(held).flatMap(([id, since]) =>
      failing.has(id) && nowMs - since >= LONG_SILENCE_MS
        ? [[id, formatRelativeElapsed(nowMs - since).value] as const]
        : [],
    ),
  );
}

function readHeld(): SilentSince {
  try {
    return getLocalStorageItem(STORAGE_KEY, SilentSince) ?? {};
  } catch {
    return {};
  }
}

const NONE: { readonly held: SilentSince; readonly failing: ReadonlySet<string> } = {
  held: {},
  failing: new Set(),
};
const silenceAtom = Atom.make(NONE).pipe(Atom.keepAlive);

/** Records on this device when a saved server stops answering, across restarts of the app. */
export function startSilentEnvironmentTracking(): () => void {
  const update = () => {
    const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    // Another window may have written since, so start from what is stored.
    const held = readHeld();
    const environments = appAtomRegistry.get(environmentsAtom);
    const next = trackSilence(
      held,
      environments,
      catalog.isReady ? new Set(catalog.entries.keys()) : null,
      Date.now(),
    );
    if (next !== held) {
      try {
        setLocalStorageItem(STORAGE_KEY, next, SilentSince);
      } catch (error) {
        console.error("Could not save which servers stopped answering.", error);
      }
    }
    const { failing } = appAtomRegistry.get(silenceAtom);
    appAtomRegistry.set(silenceAtom, { held: next, failing: trackFailing(failing, environments) });
  };
  return appAtomRegistry.subscribe(environmentsAtom, update, { immediate: true });
}

/** Saved servers that have not answered for hours, each with for how long, such as "3d". */
export function useLongSilences(): ReadonlyMap<string, string> {
  const { held, failing } = useAtomValue(silenceAtom);
  return longSilences(held, failing, minuteTickMs(useNowMinute()));
}
