import { connectionNeedsPairing } from "@weave/client-runtime/connection";
import { sessionDeniesScope } from "@weave/client-runtime/state/session";
import { AuthOrchestrationReadScope, type EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { isEnvironmentOnThisComputer } from "../connection/desktopLocal";
import { environmentPresentations } from "./presentation";
import { environmentSession, sessionHasScope } from "./session";

type SignInAnswers = ReadonlyMap<EnvironmentId, "confirmed" | "refused">;
const NO_ANSWERS: SignInAnswers = new Map();

/**
 * What the servers of the desktop app's own machines last said of this device's access. A refusal
 * holds, also while a new attempt runs, until the server confirms the access again.
 */
export const localSignInsAtom = Atom.make((get): SignInAnswers => {
  const before = Option.getOrElse(get.self<SignInAnswers>(), () => NO_ANSWERS);
  if (typeof window === "undefined" || window.desktopBridge === undefined) return NO_ANSWERS;
  const next = new Map(before);
  const presentations = get(environmentPresentations.presentationsAtom);
  for (const [environmentId, entry] of get(environmentCatalog.catalogValueAtom).entries) {
    if (entry.starting === true || !isEnvironmentOnThisComputer(entry.target, true)) continue;
    const session = get(environmentSession.sessionStateAtom(environmentId));
    const phase = presentations.get(environmentId)?.connection.phase;
    if (
      sessionDeniesScope(session, AuthOrchestrationReadScope) ||
      (phase !== undefined && connectionNeedsPairing(phase))
    )
      next.set(environmentId, "refused");
    else if (
      sessionHasScope(session, AuthOrchestrationReadScope) &&
      (before.get(environmentId) !== "refused" || phase === "connected")
    )
      next.set(environmentId, "confirmed");
  }
  const isSame =
    next.size === before.size && [...next].every(([id, answer]) => before.get(id) === answer);
  return isSame ? before : next;
}).pipe(Atom.withLabel("web-local-sign-ins"));

/** Whether a machine of the desktop app has refused this device, so nothing of it may show. */
export const isRefusedAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => get(localSignInsAtom).get(environmentId) === "refused").pipe(
    Atom.withLabel(`web-local-sign-in-refused:${environmentId}`),
  ),
);
