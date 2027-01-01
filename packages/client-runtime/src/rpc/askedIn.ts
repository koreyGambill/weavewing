import type { EnvironmentId, ProfileId } from "@weave/contracts";
import * as Context from "effect/Context";
import { Atom } from "effect/reactivity";

type OpenProfile = { readonly environmentId: EnvironmentId; readonly id: ProfileId } | null;

/** The profile the app shows now, set with every switch. Null without profiles, as on the phone. */
export const openProfileAtom = Atom.make<OpenProfile>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("environment-data:open-profile"),
);

/**
 * The profile that was open when the user acted. A command can wait in line or for an upload while
 * they switch, and must still count for where they were. Undefined outside a command.
 */
export const AskedIn = Context.Reference<OpenProfile | undefined>(
  "@weave/client-runtime/rpc/askedIn/AskedIn",
  { defaultValue: () => undefined },
);
