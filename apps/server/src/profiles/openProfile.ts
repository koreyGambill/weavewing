import { OPEN_PROFILE_HEADER, ProfileId } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import type * as Headers from "effect/http/Headers";

/**
 * The profile open in the window that a request comes from; see `OPEN_PROFILE_HEADER`. An app that
 * never says shows everything. What it starts belongs to the first profile, with its settings.
 */
export const OpenProfile = Context.Reference<ProfileId | undefined>("weave/profiles/OpenProfile", {
  defaultValue: () => undefined,
});

const isProfileId = Schema.is(ProfileId);

export const openProfileOf = (headers: Headers.Headers) => {
  const named = headers[OPEN_PROFILE_HEADER];
  return isProfileId(named) ? named : undefined;
};
