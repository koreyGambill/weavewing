import { type EnvironmentId, ProfileId } from "@weave/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { ofBrowser, ofWindow, readStored, WINDOW_KEY } from "./profileStorage";

let open: { readonly environmentId: EnvironmentId; readonly id: ProfileId } | null = null;

const decodeOpen = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ open: Schema.NullOr(ProfileId) })),
);
/** Known before the list of profiles, so the window never starts with another profile's settings. */
const storedOpen = () =>
  Option.getOrNull(
    Option.orElse(decodeOpen(readStored(ofWindow, WINDOW_KEY)), () =>
      decodeOpen(readStored(ofBrowser, WINDOW_KEY)),
    ),
  )?.open ?? null;

/** Whose settings this window reads. Set by hand, as the list of profiles is read through them. */
export const openProfileIdAtom = Atom.make<ProfileId | null>(storedOpen()).pipe(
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
