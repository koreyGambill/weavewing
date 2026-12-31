import type { EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { resolveInitialServerAuthGateState } from "../environments/primary/auth";
import {
  forgetConfirmedSignIn,
  rememberConfirmedSignIn,
  stuckNoteAtom,
} from "../environments/primary/confirmedSignIns";
import {
  confirmingSignInAtom,
  earlyMachine,
  endEarlyStart,
  mayShowEarly,
  openConnections,
} from "../environments/primary/earlyStart";
import { ensureClientSettingsHydrated, getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { localSignInsAtom } from "./localSignIns";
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

const outcomeOf = (signIn: SignIn) =>
  signIn.status === "authenticated" ? "confirmed" : signIn.refused ? "refused" : "unanswered";

const RETRY_AFTER_MS = [1_000, 2_000, 4_000];

/**
 * A sign-in behind a list that already shows. A server that restarts in the middle breaks it off
 * without refusing, so it is tried again before the list goes for an error page.
 */
async function signInBehindTheList(first: Promise<SignIn>, location: URL): Promise<SignIn> {
  let attempt = first;
  for (const delay of RETRY_AFTER_MS) {
    const outcome = await attempt.then(outcomeOf, () => "unanswered" as const);
    if (outcome !== "unanswered") break;
    await new Promise((resolve) => setTimeout(resolve, delay));
    attempt = resolveInitialServerAuthGateState(location);
  }
  return attempt;
}

/** Lets the gate have its routes asked again when a sign-in ends behind a drawn list. */
export function startSignInGate(invalidate: () => void): void {
  askAgain = invalidate;
}

export async function resolveAuthGate(location: URL): Promise<AuthGate> {
  const gate = await resolveGate(location);
  // Also when a second try succeeds after a refusal, or on the pairing page.
  if (gate.status === "authenticated") openConnections();
  return gate;
}

async function resolveGate(location: URL): Promise<AuthGate> {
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
      running = signInBehindTheList(signIn, location);
      appAtomRegistry.set(confirmingSignInAtom, true);
      running
        .then(
          (result) => endEarlyStart(outcomeOf(result)),
          () => endEarlyStart("unanswered"),
        )
        .catch((error: unknown) => console.error("Could not end the early start.", error))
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

/** Notes for the next start which machines of the desktop app have confirmed the sign-in. */
export function startConfirmedSignInNotes(): () => void {
  if (window.desktopBridge === undefined) return () => {};
  const stopNotes = appAtomRegistry.subscribe(
    localSignInsAtom,
    (answers) => {
      for (const [environmentId, answer] of answers)
        (answer === "confirmed" ? rememberConfirmedSignIn : forgetConfirmedSignIn)(environmentId);
    },
    { immediate: true },
  );
  const stopStuck = appAtomRegistry.subscribe(
    stuckNoteAtom,
    (stuck) => {
      if (!stuck) return;
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: "The saved thread list may show again",
          description:
            "Access was refused, so the list is hidden. This device could not store that, and may show the list for a moment at the next start.",
          timeout: 0,
        }),
      );
    },
    { immediate: true },
  );
  return () => {
    stopNotes();
    stopStuck();
  };
}
