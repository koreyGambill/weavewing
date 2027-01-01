import { EnvironmentId, PRIMARY_LOCAL_ENVIRONMENT_ID } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { isLocalEnvironmentDisabled } from "../../localEnvironment";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  forgetConfirmedSignIn,
  hasAnyConfirmedSignIn,
  hasConfirmedSignIn,
} from "./confirmedSignIns";

export interface EarlyMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

function makeEarlyStart() {
  let openOthers = () => {};
  let openOwn = () => {};
  const mayConnect = new Promise<void>((resolve) => (openOthers = resolve));
  const mayConnectOwn = new Promise<void>((resolve) => (openOwn = resolve));
  const open = () => {
    state.ownIsOpen = true;
    openOthers();
    openOwn();
  };
  const machine = findMachine();
  const state = {
    machine,
    mayConnect,
    mayConnectOwn,
    ownIsOpen: false,
    open,
    openOthers,
    over: false,
    refused: false,
    found: null as EarlyMachine | null,
  };
  void machine.then((found) => {
    state.found = found;
    if (found === null) open();
    else if (state.refused) forgetConfirmedSignIn(found.environmentId);
  });
  return state;
}

/** This computer, when the server in its own home is the one that confirmed the last sign-in. */
async function findMachine(): Promise<EarlyMachine | null> {
  // A test without a page can load this file through something else it reads.
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  if (bridge === undefined || isLocalEnvironmentDisabled() || !hasAnyConfirmedSignIn()) return null;
  try {
    const id = await bridge.getHostEnvironmentId?.();
    if (id == null) return null;
    const environmentId = EnvironmentId.make(id);
    if (!hasConfirmedSignIn(environmentId)) return null;
    const label = bridge
      .getLocalEnvironmentBootstraps()
      .find((entry) => entry.id === PRIMARY_LOCAL_ENVIRONMENT_ID)?.label;
    return { environmentId, label: label ?? "This computer" };
  } catch {
    return null;
  }
}

let start: ReturnType<typeof makeEarlyStart> | null = null;
const current = () => (start ??= makeEarlyStart());

/** True from the first drawing of the saved list until the sign-in has ended either way. */
export const confirmingSignInAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-confirming-sign-in"),
);

/** The computer whose sign-in behind the list is slow, by its name, once only it waits for that. */
export const slowSignInAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-slow-sign-in"),
);

/** Whether a computer waits for the sign-in: at first each one, then only the one it belongs to. */
export const waitsForSignInAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(confirmingSignInAtom) &&
      (get(slowSignInAtom) === null || knownEarlyMachine()?.environmentId === environmentId),
  ).pipe(Atom.withLabel(`web-waits-for-sign-in:${environmentId}`)),
);

/** The computer whose saved list may show before its server has answered, or null. */
export const earlyMachine = (): Promise<EarlyMachine | null> => current().machine;

/**
 * Settles when the page may contact a computer, or add one (null). At once in an ordinary start; with
 * an early list after the sign-in, so that nothing but the sign-in leaves the page before. If that
 * is slow, only the computer it belongs to goes on waiting, whatever address leads there.
 */
export const mayOpenConnection = (
  computer: { readonly environmentId: EnvironmentId | null; readonly isPrimary: boolean } | null,
): Promise<void> => {
  const { machine, mayConnect, mayConnectOwn } = current();
  if (computer === null) return mayConnect;
  if (computer.isPrimary) return mayConnectOwn;
  // A saved connection can start before it is known which computer this one is.
  return machine.then((own) =>
    computer.environmentId === own?.environmentId ? mayConnectOwn : mayConnect,
  );
};

/** Whether this computer may be asked for anything but the sign-in. */
export const isOwnConnectionOpen = (): boolean => current().ownIsOpen;

/** Lets the other computers go ahead. Each of them still has to accept its own sign-in. */
export function stopHoldingOthers(): void {
  const { openOthers, found } = current();
  openOthers();
  appAtomRegistry.set(slowSignInAtom, found?.label ?? "This computer");
}

/** For a sign-in that is confirmed, also one after an earlier refusal. */
export const openConnections = (): void => current().open();

/** The machine of an early start, once it is known. */
export const knownEarlyMachine = (): EarlyMachine | null => current().found;

/** False once the sign-in has ended: a list is only ever early one time. */
export const mayShowEarly = (): boolean => !current().over;

/** Deletes the note of this computer, so that the next start shows no list before it has confirmed. */
export function forgetRefusedSignIn(): void {
  const refusing = current();
  // Before anything is drawn again, so that closing the app now cannot bring the list back.
  refusing.refused = true;
  if (refusing.found !== null) forgetConfirmedSignIn(refusing.found.environmentId);
  // Noted only after this page was loaded.
  else
    void window.desktopBridge
      ?.getHostEnvironmentId?.()
      .then((id) => id !== null && forgetConfirmedSignIn(EnvironmentId.make(id)))
      .catch(() => {});
}

export function endEarlyStart(outcome: "confirmed" | "refused" | "unanswered"): void {
  const ending = current();
  // First, so that nothing that fails below can leave the list standing.
  ending.over = true;
  if (outcome === "refused") {
    forgetRefusedSignIn();
  } else {
    ending.open();
  }
  appAtomRegistry.set(confirmingSignInAtom, false);
  appAtomRegistry.set(slowSignInAtom, null);
}

export function __resetEarlyStartForTests(): void {
  start = null;
  appAtomRegistry.set(confirmingSignInAtom, false);
  appAtomRegistry.set(slowSignInAtom, null);
}
