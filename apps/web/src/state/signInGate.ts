import type { EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  isRefusal,
  resolveInitialServerAuthGateState,
  SignInUnansweredError,
} from "../environments/primary/auth";
import {
  forgetConfirmedSignIn,
  rememberConfirmedSignIn,
  stuckNoteAtom,
} from "../environments/primary/confirmedSignIns";
import {
  confirmingSignInAtom,
  earlyMachine,
  endEarlyStart,
  forgetRefusedSignIn,
  mayShowEarly,
  openConnections,
  stopHoldingOthers,
} from "../environments/primary/earlyStart";
import { ensureClientSettingsHydrated, getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentCatalog } from "../connection/catalog";
import { localSignInsAtom, type SignInAnswers } from "./localSignIns";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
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

/** This computer, if the page may be drawn before its sign-in has ended. */
async function machineToDrawFor() {
  const machine = await earlyMachine();
  if (machine === null) return null;
  // Settings that can't be read have a page of their own, which no list must come before.
  const areRead = await ensureClientSettingsHydrated().then(
    () => true,
    () => false,
  );
  if (!areRead) return null;
  // Someone who has not finished the setup belongs there, not in an old list.
  return getClientSettings().onboardingCompletedAt === null ? null : machine;
}

/** Ends once the saved list can be drawn. A start without one, or with an unreadable one, never does. */
async function savedListReady(): Promise<void> {
  const machine = await machineToDrawFor();
  if (machine === null) return new Promise(() => {});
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
const outcomeOfError = (error: unknown) => (isRefusal(error) ? "refused" : "unanswered");

let giveUp = () => {};
/** Gives the early list up for the error page of a start without one. */
export const showSignInError = () => giveUp();

const RETRY_AFTER_MS = [1_000, 2_000, 4_000];
const RETRY_EVERY_MS = 5_000;
/** Longer than most starts take. From here on the other computers no longer wait for the sign-in. */
const SLOW_AFTER_MS = 15_000;

/**
 * Counts from the start of the sign-in, whether or not there is a list to show meanwhile. `isSlow`
 * ends where the page has to be drawn without one, so that it can say what it waits for.
 */
function startSlowClock() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isSlow = new Promise<void>((resolve) => {
    timer = setTimeout(async () => {
      // Waits until it is known which computer this one is, as no other can be told from it before.
      if ((await machineToDrawFor()) === null || !mayShowEarly()) return;
      stopHoldingOthers();
      resolve();
    }, SLOW_AFTER_MS);
  });
  return { isSlow, stop: () => clearTimeout(timer) };
}
let slowClock: ReturnType<typeof startSlowClock> | null = null;
function stopSlowClock() {
  slowClock?.stop();
  slowClock = null;
}

/** What one start left running, so that the next test begins with its own. */
export function __resetSignInGateForTests(): void {
  stopSlowClock();
  running = null;
}

/**
 * A sign-in behind a page that already shows. Only an answer takes its list away, so it goes on for
 * as long as there is none, and asks at once when the desktop app reports its server. The user can
 * end it to see the error.
 */
async function signInBehindThePage(first: Promise<SignIn>, location: URL): Promise<SignIn> {
  let endPause = () => {};
  let failure: unknown = new SignInUnansweredError();
  const gaveUp = new Promise<never>((_, reject) => (giveUp = () => reject(failure)));
  const stopListening = window.desktopBridge?.onLocalEnvironmentReady?.(() => endPause());
  try {
    let attempt = first;
    for (let tries = 0; ; tries += 1) {
      const outcome = await Promise.race([
        attempt.then(outcomeOf, (error: unknown) => {
          failure = error;
          return outcomeOfError(error);
        }),
        gaveUp,
      ]);
      if (outcome !== "unanswered") return await attempt;
      const pause = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, RETRY_AFTER_MS[tries] ?? RETRY_EVERY_MS);
        endPause = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      await Promise.race([pause, gaveUp]);
      attempt = resolveInitialServerAuthGateState(location);
    }
  } finally {
    stopSlowClock();
    stopListening?.();
  }
}

/** Lets the gate have its routes asked again when a sign-in ends behind a drawn list. */
export function startSignInGate(invalidate: () => void): void {
  askAgain = invalidate;
}

let wasRefused = false;
/** Also deletes the note when the early start is over, as after "Show error". */
function afterAnswer(isRefused: boolean, isConfirmed: boolean): void {
  if (isRefused) forgetRefusedSignIn();
  const environmentId = appAtomRegistry.get(primaryEnvironmentIdAtom);
  // Its connection was blocked by the refusal, and waits for someone to act.
  if (isConfirmed && wasRefused && environmentId !== null)
    void environmentCatalog.retryNow.run(appAtomRegistry, environmentId);
  if (isRefused || isConfirmed) wasRefused = isRefused;
}

export async function resolveAuthGate(location: URL): Promise<AuthGate> {
  let staysLocked = false;
  try {
    const gate = await resolveGate(location);
    staysLocked =
      gate.status === "confirming" || (gate.status === "requires-auth" && gate.refused === true);
    afterAnswer(gate.status === "requires-auth" && staysLocked, gate.status === "authenticated");
    return gate;
  } catch (error) {
    staysLocked = isRefusal(error);
    afterAnswer(staysLocked, false);
    throw error;
  } finally {
    // Every way out but a refusal opens them, also one that throws: its page waits for a connection.
    if (!staysLocked) openConnections();
  }
}

/** The answer to a sign-in with no list in front of it. No list is early after it. */
async function lastAnswer(signIn: Promise<SignIn>): Promise<SignIn> {
  try {
    const result = await signIn;
    if (mayShowEarly()) endEarlyStart(outcomeOf(result));
    return result;
  } catch (error) {
    if (mayShowEarly()) endEarlyStart(outcomeOfError(error));
    throw error;
  } finally {
    stopSlowClock();
  }
}

async function resolveGate(location: URL): Promise<AuthGate> {
  if (location.pathname.replace(/\/+$/, "") === "/pair")
    return lastAnswer(resolveInitialServerAuthGateState(location));
  const before = running;
  const signIn = before ?? resolveInitialServerAuthGateState(location);
  if (!mayShowEarly()) {
    running = null;
    return signIn;
  }
  slowClock ??= startSlowClock();
  const first = await Promise.race([
    signIn.then(
      () => "signed-in" as const,
      () => "signed-in" as const,
    ),
    // Once drawn, the page stays: going elsewhere on it must not wait for a list again.
    (before === null ? Promise.race([savedListReady(), slowClock.isSlow]) : Promise.resolve()).then(
      () => "page" as const,
    ),
  ]);
  if (first === "page" && mayShowEarly()) {
    if (before === null) {
      running = signInBehindThePage(signIn, location);
      appAtomRegistry.set(confirmingSignInAtom, true);
      running
        .then(
          (result) => endEarlyStart(outcomeOf(result)),
          (error: unknown) => endEarlyStart(outcomeOfError(error)),
        )
        .catch((error: unknown) => console.error("Could not end the early start.", error))
        .then(() => askAgain());
    }
    return { status: "confirming" };
  }
  try {
    return await lastAnswer(signIn);
  } finally {
    running = null;
  }
}

/** Notes for the next start which machines of the desktop app have confirmed the sign-in. */
export function startConfirmedSignInNotes(): () => void {
  if (window.desktopBridge === undefined) return () => {};
  let noted: SignInAnswers = new Map();
  const stopNotes = appAtomRegistry.subscribe(
    localSignInsAtom,
    (answers) => {
      const before = noted;
      noted = answers;
      // An old answer says nothing new: the note may have been deleted since.
      for (const [environmentId, answer] of answers)
        if (before.get(environmentId) !== answer)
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
