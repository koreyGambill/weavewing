import {
  AuthSessionId,
  AuthStandardClientScopes,
  channelSlugFor,
  FeedGrantName,
  FeedPostChannels,
  mcpClientScopes,
} from "@weave/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag, GlobalFlag } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";

import {
  formatIssuedPairingCredential,
  formatIssuedSession,
  formatPairingCredentialList,
  formatSessionList,
} from "../cliAuthFormat.ts";
import * as ServerConfig from "../config.ts";
import { authScopesFlag } from "./authScopes.ts";
import {
  authLocationFlags,
  type CliAuthLocationFlags,
  DurationFromString,
  resolveCliAuthConfig,
} from "./config.ts";
import { revokeSession } from "./revokeSession.ts";

const runWithEnvironmentAuth = Effect.fn("auth.runWithEnvironmentAuth")(function* <A, E, R = never>(
  flags: CliAuthLocationFlags,
  run: (
    environmentAuth: EnvironmentAuth.EnvironmentAuth["Service"],
    config: ServerConfig.ServerConfig["Service"],
  ) => Effect.Effect<A, E, R>,
  options?: {
    readonly quietLogs?: boolean;
  },
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, options);
  const minimumLogLevel = options?.quietLogs ? "Error" : config.logLevel;
  return yield* Effect.gen(function* () {
    const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
    return yield* run(environmentAuth, config);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(EnvironmentAuth.layerRuntime).pipe(
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, minimumLogLevel)),
      ),
    ),
  );
});

const ttlFlag = Flag.String("ttl").pipe(
  Flag.withSchema(DurationFromString),
  Flag.withDescription("TTL, for example `5m`, `1h`, `30d`, or `15 minutes`."),
  Flag.optional,
);

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Emit JSON instead of human-readable output."),
  Flag.withDefault(false),
);

const labelFlag = Flag.String("label").pipe(
  Flag.withDescription("Optional human-readable label."),
  Flag.optional,
);

const subjectFlag = Flag.String("subject").pipe(
  Flag.withDescription(
    "Optional session subject. Any value other than the default makes the token count as a person's client, which can answer approvals and delete threads for good.",
  ),
  Flag.optional,
);

const baseUrlFlag = Flag.String("base-url").pipe(
  Flag.withSchema(
    Schema.URLFromString.pipe(
      Schema.check(
        Schema.makeFilter((url) => url.protocol === "http:" || url.protocol === "https:", {
          expected: "an http:// or https:// URL",
        }),
      ),
    ),
  ),
  Flag.withDescription("Optional public base URL used to print a ready `/pair#token=...` link."),
  Flag.optional,
);

const tokenOnlyFlag = Flag.Boolean("token-only").pipe(
  Flag.withDescription("Print only the issued bearer token."),
  Flag.withDefault(false),
);

/** Channel names or slugs, as the slugs a Post-to-feeds grant stores. */
const feedFlag = Flag.String("feed").pipe(
  Flag.withDescription(
    "A channel a Post-to-feeds code or sign-in may post to, by name or slug. Repeat for more.",
  ),
  Flag.atLeast(0),
  Flag.map((names) => [...new Set(names.map(channelSlugFor))]),
);

/** An expected refusal: one line on stderr and a failing exit, not a stack trace. */
class FeedFlagError extends Schema.TaggedError<FeedFlagError>()("FeedFlagError", {
  message: Schema.String,
}) {
  override readonly [Runtime.errorReported] = false;
}

const isFeedFlagError = Schema.is(FeedFlagError);

const reportFeedFlagErrors = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((error) =>
      isFeedFlagError(error) ? Console.error(error.message) : Effect.void,
    ),
  );

const decodeFeeds = Schema.decodeUnknownEffect(FeedPostChannels);
const decodeFeedGrantName = Schema.decodeUnknownEffect(FeedGrantName);
const feedsOrFail = (feeds: ReadonlyArray<string>) =>
  decodeFeeds(feeds).pipe(
    Effect.mapError(
      () =>
        new FeedFlagError({
          message: `--feed takes 1 to 20 channels other than alerts; got ${feeds.join(", ") || "none"}.`,
        }),
    ),
  );

const pairingCreateCommand = Command.make("create", {
  ...authLocationFlags,
  scopes: authScopesFlag(AuthStandardClientScopes),
  feeds: feedFlag,
  ttl: ttlFlag,
  label: labelFlag,
  baseUrl: baseUrlFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Issue a new client pairing token. With --feed and --label, issue a Post to channels code: the agent that signs in with it may only post to those channels, under that name.",
  ),
  Command.withExamples([
    {
      command: `weavewing auth pairing create --label "Sam's agents" --feed shared-work`,
      description: "A code for someone else's agent to post to one channel.",
    },
  ]),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const feeds = flags.feeds.length === 0 ? undefined : yield* feedsOrFail(flags.feeds);
          const grantName =
            feeds === undefined
              ? undefined
              : yield* decodeFeedGrantName(Option.getOrElse(flags.label, () => "")).pipe(
                  Effect.mapError(
                    () =>
                      new FeedFlagError({
                        message: `A Post to channels code needs --label: the name its posts carry, such as "Sam's agents", up to 256 characters.`,
                      }),
                  ),
                );
          const issued = yield* environmentAuth.createPairingLink({
            scopes: feeds === undefined ? flags.scopes : mcpClientScopes("post-to-feeds"),
            subject: "one-time-token",
            ...(feeds === undefined ? {} : { feedChannels: feeds }),
            ...(Option.isSome(flags.ttl) ? { ttl: flags.ttl.value } : {}),
            ...(grantName !== undefined
              ? { label: grantName }
              : Option.isSome(flags.label)
                ? { label: flags.label.value }
                : {}),
          });
          // A FEEDS- code signs an agent in through /mcp; a /pair page cannot spend it.
          const output = formatIssuedPairingCredential(issued, {
            json: flags.json,
            ...(Option.isSome(flags.baseUrl) && feeds === undefined
              ? { baseUrl: flags.baseUrl.value.href }
              : {}),
          });
          yield* Console.log(output);
        }),
      {
        quietLogs: flags.json,
      },
    ).pipe(reportFeedFlagErrors),
  ),
);

const pairingListCommand = Command.make("list", {
  ...authLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List active client pairing tokens without revealing their secrets."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const pairingLinks = yield* environmentAuth.listPairingLinks({
            excludeSubjects: [EnvironmentAuth.INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT],
          });
          yield* Console.log(formatPairingCredentialList(pairingLinks, { json: flags.json }));
        }),
      {
        quietLogs: flags.json,
      },
    ),
  ),
);

const pairingRevokeCommand = Command.make("revoke", {
  ...authLocationFlags,
  id: Argument.String("id").pipe(Argument.withDescription("Pairing credential id to revoke.")),
}).pipe(
  Command.withDescription("Revoke an active client pairing token."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(flags, (environmentAuth) =>
      Effect.gen(function* () {
        const revoked = yield* environmentAuth.revokePairingLink(flags.id);
        yield* Console.log(
          revoked
            ? `Revoked pairing credential ${flags.id}.\n`
            : `No active pairing credential found for ${flags.id}.\n`,
        );
      }),
    ),
  ),
);

const pairingCommand = Command.make("pairing").pipe(
  Command.withDescription("Manage one-time client pairing tokens."),
  Command.withSubcommands([pairingCreateCommand, pairingListCommand, pairingRevokeCommand]),
);

const sessionIssueCommand = Command.make("issue", {
  ...authLocationFlags,
  scopes: authScopesFlag(AuthStandardClientScopes),
  ttl: ttlFlag,
  label: labelFlag,
  subject: subjectFlag,
  tokenOnly: tokenOnlyFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Issue a scoped bearer access token for headless or remote clients."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const issued = yield* environmentAuth.issueSession({
            scopes: flags.scopes,
            ...(Option.isSome(flags.ttl) ? { ttl: flags.ttl.value } : {}),
            ...(Option.isSome(flags.label) ? { label: flags.label.value } : {}),
            ...(Option.isSome(flags.subject) ? { subject: flags.subject.value } : {}),
          });
          yield* Console.log(
            formatIssuedSession(issued, {
              json: flags.json,
              tokenOnly: flags.tokenOnly,
            }),
          );
        }),
      {
        quietLogs: flags.json || flags.tokenOnly,
      },
    ),
  ),
);

const sessionListCommand = Command.make("list", {
  ...authLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List active sessions without revealing bearer tokens."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const sessions = yield* environmentAuth.listSessions();
          yield* Console.log(formatSessionList(sessions, { json: flags.json }));
        }),
      {
        quietLogs: flags.json,
      },
    ),
  ),
);

/** An expected outcome that the person must act on: no stack trace, but a failing exit. */
class ConnectionsMayBeOpenError extends Schema.TaggedError<ConnectionsMayBeOpenError>()(
  "ConnectionsMayBeOpenError",
  {
    sessionId: AuthSessionId,
    revoked: Schema.Boolean,
    connections: Schema.Literals(["unanswered", "older-server"]),
  },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    const done = this.revoked
      ? `Revoked session ${this.sessionId}: it cannot connect again.`
      : `No active session found for ${this.sessionId}.`;
    return this.connections === "older-server"
      ? `${done} But the running server is older than this command, so a connection it already has may stay open. Restart the server to end it.`
      : `${done} But the running server did not answer, so a connection it already has may stay open. Run this command again, or restart the server to end it.`;
  }
}
const isConnectionsMayBeOpenError = Schema.is(ConnectionsMayBeOpenError);

const sessionRevokeCommand = Command.make("revoke", {
  ...authLocationFlags,
  sessionId: Argument.String("session-id").pipe(
    Argument.withDescription("Session id to revoke."),
    Argument.withSchema(AuthSessionId),
  ),
}).pipe(
  Command.withDescription("Revoke an active session and end its open connections."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(flags, (_environmentAuth, config) =>
      Effect.gen(function* () {
        const { revoked, connections } = yield* revokeSession(
          config.serverRuntimeStatePath,
          flags.sessionId,
        );
        if (connections === "unanswered" || connections === "older-server") {
          return yield* new ConnectionsMayBeOpenError({
            sessionId: flags.sessionId,
            revoked,
            connections,
          });
        }
        yield* Console.log(
          !revoked
            ? `No active session found for ${flags.sessionId}.${connections === "ended" ? " Any connection it still had open is closed now." : ""}\n`
            : connections === "ended"
              ? `Revoked session ${flags.sessionId} and disconnected it.\n`
              : `Revoked session ${flags.sessionId}. No server is running, so it had no open connection.\n`,
        );
      }).pipe(Effect.provide(FetchHttpClient.layer)),
    ).pipe(
      Effect.tapError((error) =>
        isConnectionsMayBeOpenError(error) ? Console.error(error.message) : Effect.void,
      ),
    ),
  ),
);

const sessionSetFeedsCommand = Command.make("set-feeds", {
  ...authLocationFlags,
  sessionId: Flag.String("session").pipe(
    Flag.withSchema(AuthSessionId),
    Flag.withDescription("The Post-to-feeds sign-in or link to change, from `auth session list`."),
  ),
  feeds: feedFlag,
}).pipe(
  Command.withDescription(
    "Replace the channels a Post-to-feeds sign-in or link may post to. Its next post sees them.",
  ),
  Command.withExamples([
    {
      command: "weavewing auth session set-feeds --session <session-id> --feed shared-work",
      description: "Let it post to shared-work only.",
    },
  ]),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(flags, (environmentAuth) =>
      Effect.gen(function* () {
        const feeds = yield* feedsOrFail(flags.feeds);
        const updated = yield* environmentAuth.setClientFeedChannels(flags.sessionId, feeds);
        if (!updated) {
          return yield* new FeedFlagError({
            message: `No active Post to channels session found for ${flags.sessionId}. It may have expired or been removed.`,
          });
        }
        yield* Console.log(`${flags.sessionId} may now post only to ${feeds.join(", ")}.\n`);
      }),
    ).pipe(reportFeedFlagErrors),
  ),
);

const sessionCommand = Command.make("session").pipe(
  Command.withDescription("Manage bearer sessions."),
  Command.withSubcommands([
    sessionIssueCommand,
    sessionListCommand,
    sessionRevokeCommand,
    sessionSetFeedsCommand,
  ]),
);

export const authCommand = Command.make("auth").pipe(
  Command.withDescription("Manage the local auth control plane for headless deployments."),
  Command.withSubcommands([pairingCommand, sessionCommand]),
);
