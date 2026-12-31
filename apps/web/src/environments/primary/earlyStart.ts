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
  let open = () => {};
  const mayConnect = new Promise<void>((resolve) => (open = resolve));
  const machine = findMachine();
  const state = {
    machine,
    mayConnect,
    open: () => open(),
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

/** The computer whose saved list may show before its server has answered, or null. */
export const earlyMachine = (): Promise<EarlyMachine | null> => current().machine;

/**
 * Settles when the page may open connections, to any computer. At once in an ordinary start; with an
 * early list only after the sign-in, so that nothing but the sign-in leaves the page before.
 */
export const mayOpenConnections = (): Promise<void> => current().mayConnect;

/** For a sign-in that is confirmed, also one after an earlier refusal. */
export const openConnections = (): void => current().open();

/** The machine of an early start, once it is known. */
export const knownEarlyMachine = (): EarlyMachine | null => current().found;

/** False once the sign-in has ended: a list is only ever early one time. */
export const mayShowEarly = (): boolean => !current().over;

export function endEarlyStart(outcome: "confirmed" | "refused" | "unanswered"): void {
  const ending = current();
  // First, so that nothing that fails below can leave the list standing.
  ending.over = true;
  if (outcome === "refused") {
    // Before anything is drawn again, so that closing the app now cannot bring the list back.
    ending.refused = true;
    if (ending.found !== null) forgetConfirmedSignIn(ending.found.environmentId);
  } else {
    ending.open();
  }
  appAtomRegistry.set(confirmingSignInAtom, false);
}

export function __resetEarlyStartForTests(): void {
  start = null;
  appAtomRegistry.set(confirmingSignInAtom, false);
}
