import {
  type ConnectionAttemptError,
  ConnectionBlockedError,
  type ConnectionOnboarding,
} from "@weave/client-runtime/connection";
import { ENVIRONMENT_DESCRIPTOR_PATH } from "@weave/contracts";
import { isLocalLoopbackHost } from "@weave/shared/hostClassification";
import { resolveRemotePairingTarget } from "@weave/shared/remote";
import * as Effect from "effect/Effect";

/** Whether something answers there. The browser hides the reply, and no code is sent. */
async function answers(httpBaseUrl: string): Promise<boolean> {
  try {
    await fetch(new URL(ENVIRONMENT_DESCRIPTOR_PATH, httpBaseUrl), {
      mode: "no-cors",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * A browser reports an address that refuses this app exactly like one that is down. This tells them
 * apart, because only the first needs a different address.
 */
export const explainUnreachablePairing = Effect.fnUntraced(function* <E>(
  input: ConnectionOnboarding.PairingConnectionInput,
  error: E | ConnectionAttemptError,
) {
  const { httpBaseUrl, tailcatAddress } = resolveRemotePairingTarget(input);
  if (tailcatAddress !== undefined) return error;
  const url = new URL(httpBaseUrl);
  if (
    window.location.protocol === "https:" &&
    url.protocol === "http:" &&
    !isLocalLoopbackHost(url.hostname)
  ) {
    return new ConnectionBlockedError({
      reason: "configuration",
      detail: `This page uses HTTPS, so the browser will not let it call ${url.origin}, which does not. Open ${url.origin} in the browser itself, or use an HTTPS address for that computer. The code has not been used.`,
      hop: "device",
    });
  }
  if (!(yield* Effect.promise(() => answers(httpBaseUrl)))) return error;
  return new ConnectionBlockedError({
    reason: "configuration",
    detail: `${url.origin} is running, but it does not let this app call it. A development server's web address works only in a browser. Run \`weavewing pair\` on that computer and paste the link it prints for an app window. The code has not been used.`,
    hop: "server",
  });
});
