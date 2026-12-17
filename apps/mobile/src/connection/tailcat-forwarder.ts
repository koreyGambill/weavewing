import { ConnectionBlockedError, ConnectionTransientError } from "@weave/client-runtime/connection";
import { ClientCapabilities } from "@weave/client-runtime/platform";
import { TAILCAT_SERVED_PORT } from "@weave/contracts";
import * as Effect from "effect/Effect";

/** The WeaveTailcat native module. Its errors never carry the address. */
export interface NativeTailcatModule {
  /** Opens a loopback listener on this device that reaches `port` at the address. */
  openForward(
    address: string,
    port: number,
  ): Promise<{ readonly id: string; readonly port: number }>;
  closeForward(id: string): Promise<void>;
}

/** Reaches a tailcat route through a native forward, held open by the connection's scope. */
export const makeTailcatForwarder = (native: NativeTailcatModule | null) =>
  ClientCapabilities.TailcatForwarder.of({
    available: native !== null,
    forward: Effect.fn("mobile.tailcatForwarder.forward")(function* (address) {
      if (native === null) {
        return yield* new ConnectionBlockedError({
          reason: "unsupported",
          detail: "Tailcat routes are not available in this app build.",
        });
      }
      const forward = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () => native.openForward(address, TAILCAT_SERVED_PORT),
          catch: () =>
            new ConnectionTransientError({
              reason: "remote-unavailable",
              detail: "tailcat could not start a forward.",
              hop: "device",
            }),
        }),
        // A forward the app closed on its own (bundle reload, suspension) is already gone.
        (opened) =>
          Effect.tryPromise({
            try: () => native.closeForward(opened.id),
            catch: () => "already-closed" as const,
          }).pipe(Effect.ignore),
      );
      return { httpBaseUrl: `http://127.0.0.1:${String(forward.port)}/` };
    }),
  });
