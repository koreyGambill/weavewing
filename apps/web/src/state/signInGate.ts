import { AuthOrchestrationReadScope, type EnvironmentId } from "@weave/contracts";
import { sessionDeniesScope } from "@weave/client-runtime/state/session";
import { connectionNeedsPairing } from "@weave/client-runtime/connection";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { isEnvironmentOnThisComputer } from "../connection/desktopLocal";
import { resolveInitialServerAuthGateState } from "../environments/primary/auth";
import {
  forgetConfirmedSignIn,
  rememberConfirmedSignIn,
} from "../environments/primary/confirmedSignIns";
import {
  confirmingSignInAtom,
  earlyMachine,
  endEarlyStart,
  mayShowEarly,
} from "../environments/primary/earlyStart";
import { ensureClientSettingsHydrated, getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { environmentSession, sessionHasScope } from "./session";
import { allEnvironmentShellsBootstrappedAtom, environmentShell } from "./shell";
import { environmentThreadShells } from "./threads";
import { waitForAtomValue } from "./waitForAtomValue";

type SignIn = Awaited<ReturnType<typeof resolveInitialServerAuthGateState>>;
/** `confirming` shows what this device saved and allows nothing. */
export type AuthGate = SignIn | { readonly status: "confirming" };

/** Whether the saved lists are all in place and hold something to show. */
const savedListAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      Option.isSome(get(environmentShell.stateValueAtom(environmentId)).snapshot) &&
      get(allEnvironmentShellsBootstrappedAtom) &&
      get(environmentThreadShells.threadRefsAtom).length > 0,
  ).pipe(
    // Let go before the page draws, the list would load again, and its rows slide in as new ones.
    Atom.keepAlive,
    Atom.withLabel(`web-saved-list-ready:${environmentId}`),
  ),
);

/** Longer than any sign-in runs; without a list by then, none is coming. */
const SAVED_LIST_TIMEOUT_MS = 30_000;

/** Ends once the saved list can be drawn. A start without one, or with an unreadable one, never does. */
async function savedListReady(): Promise<void> {
  const machine = await earlyMachine();
  if (machine === null) return new Promise(() => {});
  await ensureClientSettingsHydrated();
  // Someone who has not finished the setup belongs there, not in an old list.
  if (getClientSettings().onboardingCompletedAt === null) return new Promise(() => {});
  const ready = await waitForAtomValue({
    registry: appAtomRegistry,
    atom: savedListAtom(machine.environmentId),
    predicate: (inPlace) => inPlace,
    timeoutMs: SAVED_LIST_TIMEOUT_MS,
  });
  if (!ready) return new Promise(() => {});
}

/** The sign-in that still ran when the page was drawn. Its answer goes to the next question. */
let running: Promise<SignIn> | null = null;
let askAgain = () => {};

const outcomeOf = (signIn: SignIn) => (signIn.status === "authenticated" ? "confirmed" : "refused");

/** Lets the gate have its routes asked again when a sign-in ends behind a drawn list. */
export function startSignInGate(invalidate: () => void): void {
  askAgain = invalidate;
}

export async function resolveAuthGate(location: URL): Promise<AuthGate> {
  if (location.pathname.replace(/\/+$/, "") === "/pair")
    return resolveInitialServerAuthGateState(location);
  const before = running;
  const signIn = before ?? resolveInitialServerAuthGateState(location);
  if (!mayShowEarly()) {
    running = null;
    return signIn;
  }
  const first = await Promise.race([
    signIn.then(
      () => "signed-in" as const,
      () => "signed-in" as const,
    ),
    savedListReady().then(() => "list" as const),
  ]);
  if (first === "list" && mayShowEarly()) {
    if (before === null) {
      running = signIn;
      appAtomRegistry.set(confirmingSignInAtom, true);
      signIn
        .then(
          (result) => endEarlyStart(outcomeOf(result)),
          () => endEarlyStart("unanswered"),
        )
        .then(() => askAgain());
    }
    return { status: "confirming" };
  }
  try {
    const result = await signIn;
    if (mayShowEarly()) endEarlyStart(outcomeOf(result));
    return result;
  } catch (error) {
    if (mayShowEarly()) endEarlyStart("unanswered");
    throw error;
  } finally {
    running = null;
  }
}

/** What the server of a machine in this app last said of this device's access, while it says so. */
const localSignInsAtom = Atom.make((get) => {
  const answers: Array<readonly [EnvironmentId, boolean]> = [];
  const connections = get(environmentPresentations.presentationsAtom);
  for (const [environmentId, entry] of get(environmentCatalog.catalogValueAtom).entries) {
    if (entry.starting === true || !isEnvironmentOnThisComputer(entry.target, true)) continue;
    const session = get(environmentSession.sessionStateAtom(environmentId));
    const phase = connections.get(environmentId)?.connection.phase;
    if (
      sessionDeniesScope(session, AuthOrchestrationReadScope) ||
      (phase !== undefined && connectionNeedsPairing(phase))
    )
      answers.push([environmentId, false]);
    else if (sessionHasScope(session, AuthOrchestrationReadScope))
      answers.push([environmentId, true]);
  }
  return answers;
}).pipe(Atom.withLabel("web-local-sign-ins"));

/** Notes for the next start which machines of the desktop app have confirmed the sign-in. */
export function startConfirmedSignInNotes(): () => void {
  if (window.desktopBridge === undefined) return () => {};
  return appAtomRegistry.subscribe(
    localSignInsAtom,
    (answers) => {
      for (const [environmentId, confirmed] of answers)
        (confirmed ? rememberConfirmedSignIn : forgetConfirmedSignIn)(environmentId);
    },
    { immediate: true },
  );
}
