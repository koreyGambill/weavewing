import type { EnvironmentId, ProfileId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";

let open: { readonly environmentId: EnvironmentId; readonly id: ProfileId } | null = null;

/** Whose settings this window reads. Set by hand, as the list of profiles is read through them. */
export const openProfileIdAtom = Atom.make<ProfileId | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-open-profile-id"),
);

/** Set with every switch. Kept apart from the atoms, whose own requests ask for it. */
export function setOpenProfileOfWindow(next: typeof open) {
  open = next;
  appAtomRegistry.set(openProfileIdAtom, next?.id ?? null);
}

/** The profile open in this window, for a request to that computer; see `OPEN_PROFILE_HEADER`. */
export const openProfileOfWindow = (environmentId: EnvironmentId) =>
  open?.environmentId === environmentId ? open.id : null;
