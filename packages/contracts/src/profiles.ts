import * as Schema from "effect/Schema";

import { ProfileId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** One of the user's profiles, such as Work and Personal. */
export const Profile = Schema.Struct({
  id: ProfileId,
  name: TrimmedNonEmptyString,
  /** Clients draw a neutral one for a symbol or color that they do not know. */
  symbol: Schema.String,
  color: Schema.String,
  /** Whether it holds everything that names no profile. */
  first: Schema.Boolean,
});
export type Profile = typeof Profile.Type;

/** In the user's order. Empty until there is a second profile. */
export const ProfileList = Schema.Array(Profile);
export type ProfileList = typeof ProfileList.Type;

/**
 * The header of a request that names the profile open in its window. Without it the server answers
 * with the first profile's settings.
 */
export const OPEN_PROFILE_HEADER = "weave-open-profile";

/** What the user picks from. `Profile` takes any, as an app may read a newer server's. */
export const PROFILE_SYMBOLS = [
  "briefcase",
  "home",
  "book",
  "music",
  "sprout",
  "wrench",
  "globe",
  "heart",
] as const;
export const PROFILE_COLORS = ["indigo", "emerald", "rose", "sky", "amber", "violet"] as const;
/** One for each of the keys 1 to 9. */
export const PROFILES_LIMIT = 9;
export const PROFILE_NAME_MAX_LENGTH = 40;

const look = {
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(PROFILE_NAME_MAX_LENGTH)),
  symbol: Schema.Literals(PROFILE_SYMBOLS),
  color: Schema.Literals(PROFILE_COLORS),
};
export const ProfileLook = Schema.Struct(look);
export type ProfileLook = typeof ProfileLook.Type;

export const ProfilesUpdateInput = Schema.Union([
  /** With the second profile the first gets its name too: it holds everything there was before. */
  Schema.TaggedStruct("create", {
    first: Schema.optionalKey(ProfileLook),
    profile: ProfileLook,
    /** `fresh` is Weavewing's defaults, also for what agents may do. `copy` is the first profile's. */
    settings: Schema.Literals(["fresh", "copy"]),
    /** The accounts it leaves out, saved with the profile. Without it, none, or those a copy brings. */
    withheldProviderInstances: Schema.optionalKey(Schema.Array(ProviderInstanceId)),
  }),
  Schema.TaggedStruct("edit", {
    id: ProfileId,
    name: Schema.optionalKey(look.name),
    symbol: Schema.optionalKey(look.symbol),
    color: Schema.optionalKey(look.color),
  }),
  /** Every profile, in its new place. */
  Schema.TaggedStruct("order", { ids: Schema.Array(ProfileId) }),
]);
export type ProfilesUpdateInput = typeof ProfilesUpdateInput.Type;

const REFUSALS = {
  closed: "Profiles can't be created yet.",
  "name-taken": "Another profile has this name.",
  "too-many": "There can be at most nine profiles.",
  changed: "The profiles have changed meanwhile. Look at the list and try again.",
} as const;

export class ProfilesRefusedError extends Schema.TaggedError<ProfilesRefusedError>()(
  "ProfilesRefusedError",
  { reason: Schema.Literals(["closed", "name-taken", "too-many", "changed"]) },
) {
  override get message(): string {
    return REFUSALS[this.reason];
  }
}

export class ProfilesError extends Schema.TaggedError<ProfilesError>()("ProfilesError", {
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return "Could not read or change the profiles.";
  }
}
