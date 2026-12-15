import { AuthChannelsPostScope, AuthGrantScope } from "@weave/contracts";
import { Flag } from "effect/cli";

export const authScopesFlag = (defaults: ReadonlyArray<AuthGrantScope>) =>
  // A Post-to-feeds code also needs its name and feeds: `auth pairing create --feed`.
  Flag.Literals(
    "scope",
    AuthGrantScope.literals.filter((scope) => scope !== AuthChannelsPostScope),
  ).pipe(
    Flag.withDescription(
      `Authorization scope to grant. Repeat for multiple scopes; replaces the default set: ${defaults.join(", ")}.`,
    ),
    Flag.atLeast(0),
    Flag.map((scopes) => [...new Set(scopes.length > 0 ? scopes : defaults)]),
  );
