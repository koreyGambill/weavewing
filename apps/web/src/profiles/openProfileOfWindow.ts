import { type EnvironmentId, ProfileId } from "@weave/contracts";
import { openProfileAtom } from "@weave/client-runtime/rpc/askedIn";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { ofBrowser, ofWindow, readStored, WINDOW_KEY } from "./profileStorage";

/** The profile open in this window, `further` only when it isn't the first, and places in each. */
const WindowProfiles = Schema.Struct({
  open: Schema.NullOr(Schema.String),
  further: Schema.NullOr(ProfileId),
  last: Schema.Record(Schema.String, Schema.Unknown),
});
export type WindowProfiles = typeof WindowProfiles.Type;
const windowJson = Schema.fromJsonString(WindowProfiles);
const decodeWindow = Schema.decodeUnknownOption(windowJson);
export const encodeWindow = Schema.encodeSync(windowJson);

/**
 * A reload keeps the window's own; a new window starts as the one last used, which opened it.
 * `index.html` reads it by the same rules, a damaged entry counting as none.
 */
export const readWindow = (): WindowProfiles =>
  Option.getOrElse(
    Option.orElse(decodeWindow(readStored(ofWindow, WINDOW_KEY)), () =>
      decodeWindow(readStored(ofBrowser, WINDOW_KEY)),
    ),
    () => ({ open: null, further: null, last: {} }),
  );

/**
 * The open profile when it is a further one, whose settings and storage take the place of the first
 * one's. Null for the first. Known before the list of profiles, so the window never starts with
 * another profile's settings, and set by hand, as that list is read through these settings.
 */
export const furtherProfileAtom = Atom.make<ProfileId | null>(readWindow().further).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-further-profile"),
);

/**
 * Set with every switch. `environmentId` is null until the computer that has the profiles is known,
 * as before its sign-in: no request names a profile then, and the window shows its own all the same.
 */
export function setOpenProfileOfWindow(
  next: {
    readonly environmentId: EnvironmentId | null;
    readonly id: ProfileId;
    readonly first: boolean;
  } | null,
) {
  appAtomRegistry.set(
    openProfileAtom,
    next === null || next.environmentId === null
      ? null
      : { environmentId: next.environmentId, id: next.id },
  );
  appAtomRegistry.set(furtherProfileAtom, next === null || next.first ? null : next.id);
}

/** The profile open in this window, for a request to that computer; see `OPEN_PROFILE_HEADER`. */
export function openProfileOfWindow(environmentId: EnvironmentId) {
  const open = appAtomRegistry.get(openProfileAtom);
  return open?.environmentId === environmentId ? open.id : null;
}
