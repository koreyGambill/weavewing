import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** A URL server in Settings, named the way its row shows it. */
export const McpSignInServer = Schema.Struct({
  name: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
});
export type McpSignInServer = typeof McpSignInServer.Type;

export const McpSignInBeginInput = Schema.Struct({
  ...McpSignInServer.fields,
  /**
   * Where the browser doing the sign-in reaches this environment, such as
   * `https://host:3773`. Left out, the server's own loopback address is used.
   */
  redirectOrigin: Schema.optionalKey(TrimmedNonEmptyString),
});
export type McpSignInBeginInput = typeof McpSignInBeginInput.Type;

export const McpSignInBeginResult = Schema.Struct({
  /** The provider's sign-in page, to open in a browser. */
  authorizationUrl: Schema.String,
});
export type McpSignInBeginResult = typeof McpSignInBeginResult.Type;

/** The servers this environment holds a sign-in for. Tokens never leave the server. */
export const McpSignInStatus = Schema.Struct({
  signedIn: Schema.Array(McpSignInServer),
});
export type McpSignInStatus = typeof McpSignInStatus.Type;

export const McpSignInErrorReason = Schema.Literals([
  "serverNotFound",
  "invalidRedirect",
  "unreachable",
  "notSupported",
  "rejected",
  "expired",
  "storage",
]);
export type McpSignInErrorReason = typeof McpSignInErrorReason.Type;

const MCP_SIGN_IN_ERROR_MESSAGES = {
  serverNotFound: "That server is no longer in Settings, or its URL changed.",
  invalidRedirect: "The address to return to after signing in is not a web address.",
  unreachable: "Could not reach the server to start signing in.",
  notSupported: "This server does not offer browser sign-in. Add its token as a header instead.",
  rejected: "The server refused the sign-in.",
  expired: "This sign-in took too long or was already used. Start it again.",
  storage: "Could not save the sign-in on this environment.",
} satisfies Record<McpSignInErrorReason, string>;

export class McpSignInError extends Schema.TaggedError<McpSignInError>()("McpSignInError", {
  reason: McpSignInErrorReason,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return MCP_SIGN_IN_ERROR_MESSAGES[this.reason];
  }
}
