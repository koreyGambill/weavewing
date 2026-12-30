import * as Schema from "effect/Schema";

import { ProfileId, TrimmedNonEmptyString } from "./baseSchemas.ts";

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

export class ProfilesError extends Schema.TaggedError<ProfilesError>()("ProfilesError", {
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return "Could not read the profiles.";
  }
}
