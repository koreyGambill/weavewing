import {
  AuthMcpClientAccess,
  AuthMcpRegistrationError,
  AuthMcpTokenError,
  EnvironmentHttpApi,
  EnvironmentId,
  type ExecutionEnvironmentCapabilities,
  type ExecutionEnvironmentDescriptor,
  isManagedSettingPath,
  managedPolicyDeniedMessage,
  LEGACY_MCP_PEER_LINK_SOFTWARE_ID,
  type PeerLink,
  type PeerLinkCreateInput,
  PeerLinkError,
  type PeerLinkSummary,
} from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import {
  isLocalLoopbackHost,
  isSharedAddressSpaceHost,
  isTailnetHost,
} from "@weave/shared/hostClassification";

import { agentHome } from "../profiles/homes.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TailscaleClient from "../tailnet/TailscaleClient.ts";

const PeerHttpApi = HttpApi.make(EnvironmentHttpApi.identifier)
  .add(EnvironmentHttpApi.groups.metadata)
  .add(EnvironmentHttpApi.groups.mcpOAuth)
  .annotateMerge(EnvironmentHttpApi.annotations);

/** The redirect registered for a link. Nothing ever listens there: the code comes back in the response. */
const LINK_REDIRECT_URI = "http://127.0.0.1/weave-peer-link";
/**
 * How long a peer's descriptor or MCP handshake may take before a route counts
 * as unreachable. A tailnet or relayed route to a machine that is waking up takes longer.
 */
export const probeTimeout = (origin: string) =>
  isLocalLoopbackHost(new URL(origin).hostname) ? Duration.seconds(3) : Duration.seconds(10);
/**
 * How long this machine's Tailscale node list is trusted. A 100.x route is
 * dropped within this long of Tailscale no longer listing it.
 */
const TAILNET_MEMBERSHIP_TTL = Duration.seconds(10);
/**
 * How long the saved listing stands in when Tailscale cannot be read at all,
 * including across restarts, until a successful read replaces it.
 */
const TAILNET_SAVED_LISTING_MAX_AGE = Duration.days(30);
const SavedTailnetListing = Schema.fromJsonString(
  Schema.Struct({ readAtMillis: Schema.Number, addresses: Schema.Array(Schema.String) }),
);
const decodeSavedTailnetListing = Schema.decodeUnknownOption(SavedTailnetListing);
const encodeSavedTailnetListing = Schema.encodeSync(SavedTailnetListing);
/**
 * How long a listing waits on a link's addresses, and again on ports near them
 * when none answers. A real call still gives a waking peer `probeTimeout`.
 */
const LIST_PROBE_TIMEOUT = Duration.seconds(3);
/**
 * How far from a link's port its peer is looked for when it stops answering there.
 * The desktop app scans up from its default port for its own server, and for a
 * WSL environment until that has a saved port, so either can come back a few
 * ports away after a restart or reinstall.
 */
const NEARBY_PORT_SPAN = 8;

/** The hosts of `urls` at each port within `NEARBY_PORT_SPAN` of their own, except `urls` themselves. */
const nearbyOrigins = (urls: ReadonlyArray<string>) => {
  const own = new Set(urls.flatMap((url) => URL.parse(url)?.origin ?? []));
  const nearby = new Set<string>();
  for (const url of urls) {
    const parsed = URL.parse(url);
    if (parsed === null || parsed.port === "") continue;
    const port = Number(parsed.port);
    for (
      let candidate = port - NEARBY_PORT_SPAN;
      candidate <= port + NEARBY_PORT_SPAN;
      candidate++
    ) {
      if (candidate < 1 || candidate > 65_535) continue;
      parsed.port = String(candidate);
      if (!own.has(parsed.origin)) nearby.add(parsed.origin);
    }
  }
  return [...nearby];
};

/** Node's TLS verification code in a failed request's cause chain, if any. */
export const certificateErrorCode = (error: unknown) => {
  let current = error;
  for (let depth = 0; depth < 6 && Predicate.isObject(current); depth++) {
    if (
      Predicate.hasProperty(current, "code") &&
      typeof current.code === "string" &&
      /CERT|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)|INVALID_(CA|PURPOSE)|PATH_LENGTH_EXCEEDED|HOSTNAME_MISMATCH/.test(
        current.code,
      )
    )
      return current.code;
    current = Predicate.hasProperty(current, "cause") ? current.cause : undefined;
  }
  return undefined;
};

/** A usable link: where to reach the peer and the token to send there. */
export interface ResolvedPeerLink {
  readonly link: PeerLink;
  /** The first address that answered as this peer. */
  readonly url: string;
  readonly token: string;
  readonly secretName: string;
  /** What the peer said it can do when it answered, so a caller can skip what it lacks. */
  readonly capabilities: ExecutionEnvironmentCapabilities;
}

/** What a call records when the peer refuses the link's token; listing reads it back as `unauthorized`. */
export const LINK_CREDENTIAL_REFUSED =
  "The linked environment no longer accepts this link. It may have been revoked there; link it again.";

export const LINKED_ENVIRONMENTS_OFF =
  "Linked environments is off on this machine. Turn it on in Settings → Labs.";

/**
 * Links from this environment to others. Linking signs this environment in to
 * the peer's `/mcp` as an outside agent with a pairing code from the peer, the
 * same MCP OAuth flow an outside agent uses, without a browser. The peer's
 * session token is kept in the server secret store; the table keeps the rest.
 */
export class PeerLinks extends Context.Service<
  PeerLinks,
  {
    /** Whether the Linked environments beta (Settings → Labs) is on here. */
    readonly enabled: Effect.Effect<boolean>;
    readonly link: (input: PeerLinkCreateInput) => Effect.Effect<PeerLink, PeerLinkError>;
    readonly list: Effect.Effect<ReadonlyArray<PeerLinkSummary>, PeerLinkError>;
    /** The stored link, without asking the peer whether it answers. */
    readonly get: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<PeerLink>, PeerLinkError>;
    /** Forgets the link here. The peer still lists the session until it is revoked there. */
    readonly unlink: (environmentId: EnvironmentId) => Effect.Effect<boolean, PeerLinkError>;
    /** An address that answers as the linked peer, with its token, ready to call. */
    readonly resolve: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<ResolvedPeerLink, PeerLinkError>;
    /** Records a call's outcome only while its credential is still current. */
    readonly recordOutcome: (
      resolved: ResolvedPeerLink,
      outcome: { readonly error: string | null },
    ) => Effect.Effect<void>;
  }
>()("weave/peer/PeerLinks") {}

interface PeerLinkRow {
  readonly environment_id: string;
  readonly secret_name: string;
  readonly label: string;
  readonly urls_json: string;
  readonly access: string;
  readonly linked_at: string;
  readonly expires_at: string;
  readonly last_reached_at: string | null;
  readonly last_error: string | null;
  readonly fenced: number;
  /** The session lifetime the peer granted, which each accepted call renews there. */
  readonly lifetime_seconds: number | null;
}

const decodeUrls = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeUrls = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeAccess = Schema.decodeUnknownEffect(AuthMcpClientAccess);

/** How far a link's expiry must move before an accepted call writes it, matching the peer's own step. */
const LINK_EXTENSION_STEP = Duration.days(1);
/** The longest lifetime a link stores, so a peer cannot keep a link alive for longer than its own sessions last. */
const MAX_LINK_LIFETIME_SECONDS = Duration.toSeconds(Duration.days(30));

/** The whole seconds a peer granted, capped; null when it granted nothing usable. */
const storedLifetimeSeconds = (expiresIn: number) => {
  const seconds = Math.floor(Math.min(expiresIn, MAX_LINK_LIFETIME_SECONDS));
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
};

/** Fails with a fixed storage error that keeps its cause; the log gets the details. */
const failStorage = (cause: unknown) =>
  Effect.logWarning("Peer link storage failed", cause).pipe(
    Effect.andThen(
      Effect.fail(
        new PeerLinkError({
          reason: "storage",
          message:
            "Linked environments could not be read or saved here. The server log has details.",
          cause,
        }),
      ),
    ),
  );

/**
 * The peer's origin. The pairing code and token travel there, so plain http is
 * accepted only where the network encrypts: this machine, or a Tailscale node.
 * Other VPNs share 100.64.0.0/10, so there it must be in `tailnetAddresses`.
 */
const peerOrigin = (url: string, tailnetAddresses: Effect.Effect<ReadonlySet<string>>) => {
  const parsed = URL.parse(url);
  if (parsed === null || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    return Effect.fail(
      new PeerLinkError({
        reason: "unreachable",
        message: `${url} is not an http or https address.`,
      }),
    );
  }
  const { hostname } = parsed;
  const encrypted =
    parsed.protocol === "https:" || isLocalLoopbackHost(hostname) || isTailnetHost(hostname)
      ? Effect.succeed(true)
      : isSharedAddressSpaceHost(hostname)
        ? tailnetAddresses.pipe(Effect.map((addresses) => addresses.has(hostname)))
        : Effect.succeed(false);
  return encrypted.pipe(
    Effect.flatMap((ok) =>
      ok
        ? Effect.succeed(parsed.origin)
        : Effect.fail(
            new PeerLinkError({
              reason: "unreachable",
              message: `${url} is plain http, which would send the link's credentials unencrypted. Plain http is used only on this machine, to a Tailscale name or IPv6 address, or to a 100.x address this machine's Tailscale lists; otherwise use https.`,
            }),
          ),
    ),
  );
};

/** The system error under a failed connection, such as ECONNREFUSED or ENOTFOUND. */
const connectionCode = (cause: unknown) =>
  [cause, Predicate.hasProperty(cause, "cause") ? cause.cause : undefined]
    .map((error) => (Predicate.hasProperty(error, "code") ? error.code : undefined))
    .find(Predicate.isString);

/** Why `origin` did not answer as Weavewing, short enough for a toast. Never echoes a body. */
const probeFailure = (
  origin: string,
  error: HttpClientError.HttpClientError | Schema.SchemaError | Cause.TimeoutError,
  timeout: Duration.Duration,
) => {
  const unreachable = (message: string) => new PeerLinkError({ reason: "unreachable", message });
  const certificate = certificateErrorCode(error);
  if (certificate !== undefined) {
    return unreachable(`${origin} presented a certificate this machine rejected (${certificate}).`);
  }
  if (Cause.isTimeoutError(error)) {
    return unreachable(`${origin} did not answer within ${Duration.toSeconds(timeout)} seconds.`);
  }
  if (HttpClientError.isHttpClientError(error) && error.reason._tag === "TransportError") {
    const code = connectionCode(error.reason.cause);
    return unreachable(
      code === undefined ? `${origin} did not answer.` : `${origin} did not answer (${code}).`,
    );
  }
  return new PeerLinkError({
    reason: "not_a_weave_environment",
    message: `${origin} answered, but not as a Weavewing environment this version understands.`,
  });
};

/** Whether a peer holds a linked agent to its limits and keeps its work within its link. */
const linkLimitsHold = (peer: { readonly capabilities: ExecutionEnvironmentCapabilities }) =>
  peer.capabilities.mcpModeLimitHeader === true && peer.capabilities.linkFence === true;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const httpClient = yield* HttpClient.HttpClient;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const tailscale = yield* TailscaleClient.TailscaleClient;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Read only for a 100.x address, shared by links and calls. Every answer is saved, a stopped
  // Tailscale's empty one included, so a read that fails (WSL interop can stall for seconds,
  // often just after a restart) uses the last answer rather than dropping every tailnet link.
  const savedListingFile = path.join(config.stateDir, "tailnet-addresses.json");
  const saveListing = (addresses: ReadonlySet<string>) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((readAtMillis) => {
        const partial = `${savedListingFile}.${process.pid}.part`;
        return fileSystem
          .writeFileString(
            partial,
            encodeSavedTailnetListing({ readAtMillis, addresses: [...addresses] }),
            { mode: 0o600 },
          )
          .pipe(
            Effect.andThen(fileSystem.rename(partial, savedListingFile)),
            Effect.ensuring(fileSystem.remove(partial, { force: true }).pipe(Effect.ignore)),
          );
      }),
      Effect.catch((cause) => Effect.logWarning("Saving the tailnet listing failed", cause)),
    );
  const savedListing = Effect.all([
    fileSystem.readFileString(savedListingFile).pipe(Effect.option),
    Clock.currentTimeMillis,
  ]).pipe(
    Effect.map(([text, now]): ReadonlySet<string> => {
      const saved = Option.flatMap(text, decodeSavedTailnetListing);
      return Option.isSome(saved) &&
        now - saved.value.readAtMillis <= Duration.toMillis(TAILNET_SAVED_LISTING_MAX_AGE)
        ? new Set(saved.value.addresses)
        : new Set();
    }),
  );
  const tailnetAddresses = yield* Effect.cachedWithTTL(
    tailscale.peers.pipe(
      Effect.map(
        ({ running, self, peers }): ReadonlySet<string> =>
          new Set(running ? [self, ...peers].flatMap((node) => node?.tailnetAddresses ?? []) : []),
      ),
      Effect.tap(saveListing),
      Effect.catch(() => savedListing),
    ),
    TAILNET_MEMBERSHIP_TTL,
  );
  // Relinking ends the earlier link, there and here, before it exchanges the new code and saves the
  // new token, so those steps must stay ordered.
  const linking = yield* Semaphore.make(1);
  const enabled = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.linkedEnvironmentsEnabled),
    Effect.orElseSucceed(() => false),
  );

  const policy = serverSettings.managedPolicy;
  const policyDenial =
    policy !== undefined && isManagedSettingPath(policy, "linkedEnvironmentsEnabled")
      ? enabled.pipe(
          Effect.map((on) =>
            on ? undefined : managedPolicyDeniedMessage(policy.organization, "linked environments"),
          ),
        )
      : Effect.undefined;

  /** A fresh name for one link's token; the row records it. */
  const newSecretName = random.randomBytes(16).pipe(
    Effect.map((bytes) => `peer-link-${Hex.encode(bytes)}`),
    Effect.orDie,
  );

  // Only the origin `peerOrigin` checked may receive a pairing code or token:
  // a redirect could forward them anywhere, including plain http.
  const peerHttpClient = HttpClient.transform(httpClient, (response) =>
    Effect.provideService(response, FetchHttpClient.RequestInit, { redirect: "manual" }),
  );

  /**
   * Whether the session `token` holds at `origin` has ended. `origin` must be one of the link's own
   * addresses, answering as `peer`, the environment that issued the token. A 404 is an ended
   * session only from a peer too old to grant Post to feeds: its relinks still replace the earlier
   * session by subject. From a current one it means something in between drops the route.
   */
  const revokeAt = (origin: string, token: string, peer: ExecutionEnvironmentDescriptor) =>
    peerHttpClient
      .execute(
        HttpClientRequest.post(new URL("/oauth/mcp/revoke", origin).toString()).pipe(
          HttpClientRequest.bodyUrlParams({ token }),
        ),
      )
      .pipe(
        Effect.timeout(probeTimeout(origin)),
        Effect.map(
          (response) =>
            response.status === 200 ||
            (response.status === 404 && peer.capabilities.feedGrants !== true),
        ),
        Effect.orElseSucceed(() => false),
      );

  /**
   * The link's addresses its token may still go to: a 100.x route was a tailnet node when linked,
   * and another network may route it now. Fails when none is left, naming the addresses it had.
   */
  const credentialOrigins = Effect.fn("PeerLinks.credentialOrigins")(function* (link: PeerLink) {
    const urls = yield* Effect.filter(link.urls, (url) =>
      peerOrigin(url, tailnetAddresses).pipe(Effect.isSuccess),
    );
    if (urls.length === 0 && link.urls.length > 0) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: `${link.label} is linked only at ${link.urls.join(", ")}, which this machine's Tailscale no longer lists.`,
      });
    }
    return urls;
  });

  /**
   * Ends the link this machine holds to `environmentId`, there first and then here, before a new
   * one is made. Only the link's own addresses that still answer as that environment receive its
   * token: a new address could be anything claiming the id. Fails, changing nothing, when no
   * address answers or the session does not end.
   */
  const endEarlierLink = Effect.fn("PeerLinks.endEarlierLink")(function* (
    environmentId: EnvironmentId,
  ) {
    const row = yield* readRow(environmentId);
    if (Option.isNone(row)) return false;
    const earlier = yield* toLink(row.value);
    const token = yield* secrets.get(row.value.secret_name).pipe(Effect.catch(failStorage));
    if (Option.isSome(token)) {
      const origins = yield* credentialOrigins(earlier).pipe(
        Effect.mapError(
          (error) =>
            new PeerLinkError({
              reason: error.reason,
              message: `${error.message} Its earlier link could not be ended there, so nothing changed; forget the link here first.`,
            }),
        ),
      );
      const found = yield* firstAnswering(origins, environmentId);
      if (Option.isNone(found)) {
        return yield* new PeerLinkError({
          reason: "unreachable",
          message: `${earlier.label} did not answer at ${earlier.urls.join(", ")}, where this machine's earlier link to it is, so that link could not be ended and nothing changed. Check that it is running there, or forget the link here first.`,
        });
      }
      const ended = yield* revokeAt(
        found.value.url,
        new TextDecoder().decode(token.value),
        found.value.peer,
      );
      if (!ended) {
        return yield* new PeerLinkError({
          reason: "unreachable",
          message: `${earlier.label} did not end this machine's earlier link there, so nothing changed. Try again, or remove that link in ${earlier.label}'s access list first.`,
        });
      }
    }
    yield* sql`DELETE FROM peer_environment_links WHERE environment_id = ${environmentId}`.pipe(
      Effect.catch(failStorage),
    );
    yield* secrets.remove(row.value.secret_name).pipe(Effect.ignore);
    return true;
  });

  const clientFor = (origin: string) =>
    HttpApiClient.make(PeerHttpApi, { baseUrl: origin }).pipe(
      Effect.provideService(HttpClient.HttpClient, peerHttpClient),
    );

  /** The environment answering at `origin`, or why nothing there answers as Weavewing. */
  const probe = (origin: string, retries = 1) => {
    const timeout = probeTimeout(origin);
    return clientFor(origin).pipe(
      Effect.flatMap((client) =>
        client.metadata.descriptor().pipe(
          // A peer from before the Weave rename serves its descriptor only at the old path.
          Effect.catchIf(
            (error) =>
              !Cause.isTimeoutError(error) &&
              certificateErrorCode(error) === undefined &&
              !(HttpClientError.isHttpClientError(error) && error.reason._tag === "TransportError"),
            (error) => client.metadata.legacyDescriptor().pipe(Effect.mapError(() => error)),
          ),
        ),
      ),
      // A brief network drop must not list a live peer as down; the timeout still bounds both tries.
      Effect.retry({
        times: retries,
        schedule: Schedule.spaced("1 second"),
        while: (error) => certificateErrorCode(error) === undefined,
      }),
      Effect.timeout(timeout),
      // No cause: a decode error can carry the response body to the client.
      Effect.mapError((error) => probeFailure(origin, error, timeout)),
    );
  };

  /** Whether `url` answers as `environmentId`, counting any failure as no. */
  const answersAs = Effect.fn("PeerLinks.answersAs")(function* (
    url: string,
    environmentId: EnvironmentId,
    retries?: number,
  ) {
    const found = yield* probe(url, retries).pipe(Effect.option);
    return Option.filter(found, (peer) => peer.environmentId === environmentId);
  });

  /** The first of `urls` to answer as `environmentId`. They race, so a silent one never delays one that answers. */
  const firstAnswering = (
    urls: ReadonlyArray<string>,
    environmentId: EnvironmentId,
    retries?: number,
  ) =>
    urls.length === 0
      ? Effect.succeedNone
      : Effect.raceAll(
          urls.map((url) =>
            answersAs(url, environmentId, retries).pipe(
              Effect.flatMap(Effect.fromOption),
              Effect.map((peer) => ({ url, peer })),
            ),
          ),
        ).pipe(Effect.option);

  const toLink = Effect.fn("PeerLinks.toLink")(function* (row: PeerLinkRow) {
    return {
      environmentId: EnvironmentId.make(row.environment_id),
      label: row.label,
      urls: yield* decodeUrls(row.urls_json),
      access: yield* decodeAccess(row.access),
      linkedAt: DateTime.makeUnsafe(row.linked_at),
      // Its token predates link fencing, so the peer would not fence its work:
      // like an expired link, only a new pairing code brings it back.
      expiresAt: DateTime.makeUnsafe(row.fenced === 1 ? row.expires_at : row.linked_at),
      lastReachedAt: row.last_reached_at === null ? null : DateTime.makeUnsafe(row.last_reached_at),
      lastError: row.last_error,
    } satisfies PeerLink;
  }, Effect.catch(failStorage));

  const readRows = sql<PeerLinkRow>`
    SELECT * FROM peer_environment_links ORDER BY label, environment_id
  `.pipe(NodeSqliteClient.readOnly, Effect.catch(failStorage));

  const readRow = (environmentId: EnvironmentId) =>
    sql<PeerLinkRow>`
      SELECT * FROM peer_environment_links WHERE environment_id = ${environmentId}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.catch(failStorage),
      Effect.map((rows) => Option.fromNullishOr(rows[0])),
    );

  /** Signs in to the peer's `/mcp` with a pairing code: register, decide, exchange. */
  const signIn = Effect.fn("PeerLinks.signIn")(
    function* (
      origin: string,
      input: PeerLinkCreateInput,
      clientName: string,
      environmentId: EnvironmentId,
    ) {
      const client = yield* clientFor(origin);
      // Only the peer's own refusals are rejections. A dropped connection or
      // an answer this version cannot read is classified below.
      const registered = yield* client.mcpOAuth
        .register({
          payload: {
            client_name: clientName,
            redirect_uris: [LINK_REDIRECT_URI],
            // TEMPORARY: a peer from before the Weave rename recognizes a peer link only by the
            // legacy id and field; current peers accept both. Send the current ones once no
            // pre-rename peer remains.
            software_id: LEGACY_MCP_PEER_LINK_SOFTWARE_ID,
            weave_environment_id: environmentId,
            t3_environment_id: environmentId,
          },
        })
        .pipe(
          // A plain Schema.Error has no tag to catch by.
          Effect.catchIf(Schema.is(AuthMcpRegistrationError), (error) =>
            Effect.fail(
              new PeerLinkError({
                reason: "pairing_rejected",
                message: `The peer refused to register this environment: ${error.message}`,
              }),
            ),
          ),
        );
      const verifier = Base64Url.encode(yield* random.randomBytes(32));
      const challenge = Base64Url.encode(
        yield* digest.digest(Digest.sha256, new TextEncoder().encode(verifier)).pipe(Effect.orDie),
      );
      const state = Base64Url.encode(yield* random.randomBytes(16));
      const resource = `${origin}/mcp`;
      const decided = yield* client.mcpOAuth
        .decision({
          headers: {},
          payload: {
            authorization: {
              response_type: "code",
              client_id: registered.client_id,
              redirect_uri: LINK_REDIRECT_URI,
              code_challenge: challenge,
              code_challenge_method: "S256",
              state: Redacted.make(state),
              resource,
            },
            decision: { _tag: "pairing-code", access: input.access, code: input.pairingCode },
          },
        })
        .pipe(
          Effect.catchTags({
            AuthMcpApprovalError: (error) =>
              Effect.fail(
                new PeerLinkError({ reason: "pairing_rejected", message: error.message }),
              ),
          }),
        );
      const redirect = URL.parse(decided.redirectTo);
      if (redirect === null) {
        return yield* new PeerLinkError({
          reason: "incompatible",
          message: `${origin} answered the sign-in with an address this version cannot read. Update both environments.`,
        });
      }
      const code = redirect.searchParams.get("code");
      if (code === null || redirect.searchParams.get("state") !== state) {
        return yield* new PeerLinkError({
          reason: "pairing_rejected",
          message:
            redirect.searchParams.get("error_description") ??
            "The peer did not approve the link. Check the pairing code and try again.",
        });
      }
      return yield* client.mcpOAuth
        .token({
          payload: {
            grant_type: "authorization_code",
            code: Redacted.make(code),
            redirect_uri: LINK_REDIRECT_URI,
            client_id: registered.client_id,
            code_verifier: Redacted.make(verifier),
            resource,
          },
        })
        .pipe(
          Effect.catchIf(Schema.is(AuthMcpTokenError), (error) =>
            Effect.fail(
              new PeerLinkError({
                reason: "pairing_rejected",
                message: `The peer refused the sign-in: ${error.message}`,
              }),
            ),
          ),
        );
    },
    (effect, origin) =>
      effect.pipe(
        // Endpoint errors are mapped above; what is left is the peer's sign-in backoff,
        // the transport, or an answer this version cannot decode.
        Effect.catchTags({
          EnvironmentTooManyAttemptsError: (error) =>
            Effect.fail(new PeerLinkError({ reason: "pairing_rejected", message: error.message })),
          SchemaError: (cause) =>
            Effect.fail(
              new PeerLinkError({
                reason: "incompatible",
                message: `${origin} answered in a shape this version does not understand. Update both environments.`,
                cause,
              }),
            ),
          HttpClientError: (cause) =>
            Effect.fail(
              new PeerLinkError({
                reason: "unreachable",
                message: `${origin} stopped answering while linking.`,
                cause,
              }),
            ),
        }),
      ),
  );

  /**
   * The addresses that answer as `environmentId`, in the order given, with
   * what the first one answered. Addresses this environment would not send
   * credentials to are skipped; when none answers as it, the failure says why
   * for each.
   */
  const answeringAs = Effect.fn("PeerLinks.answeringAs")(function* (
    urls: ReadonlyArray<string>,
    environmentId: EnvironmentId,
    name: string,
  ) {
    const checked = yield* Effect.forEach(
      urls,
      (url) =>
        Effect.gen(function* () {
          const origin = yield* peerOrigin(url, tailnetAddresses);
          const descriptor = yield* probe(origin);
          if (descriptor.environmentId !== environmentId) {
            return yield* new PeerLinkError({
              reason: "unreachable",
              message: `${origin} answered as another environment, ${descriptor.label}.`,
            });
          }
          return { origin, descriptor };
        }).pipe(Effect.result),
      { concurrency: "unbounded" },
    );
    const matching = checked.flatMap((result) =>
      Result.isSuccess(result) ? [result.success] : [],
    );
    const first = matching[0];
    if (first === undefined) {
      const reasons = checked.flatMap((result) =>
        Result.isFailure(result) ? [result.failure.message] : [],
      );
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: `This environment could not reach ${name}: ${reasons.join(" ")}`,
      });
    }
    // Each address is kept once, even when two spellings share an origin.
    const origins = [...new Set(matching.map((found) => found.origin))];
    return { primary: first.origin, peer: first.descriptor, origins };
  });

  /** The peer at `url`, with every address checked for credentials first. */
  const answeringAt = Effect.fn("PeerLinks.answeringAt")(function* (urls: ReadonlyArray<string>) {
    const origins = yield* Effect.forEach(urls, (url) => peerOrigin(url, tailnetAddresses));
    const primary = origins[0]!;
    return { primary, peer: yield* probe(primary), origins };
  });

  const link: PeerLinks["Service"]["link"] = Effect.fn("PeerLinks.link")(function* (input) {
    if (!(yield* enabled)) {
      return yield* new PeerLinkError({ reason: "disabled", message: LINKED_ENVIRONMENTS_OFF });
    }
    const urls = [input.url, ...(input.alternateUrls ?? [])];
    // The user picked a machine: link through the addresses that answer as
    // it, so one that now answers as another never receives the pairing code.
    const { primary, peer, origins } =
      input.expectedEnvironmentId === undefined
        ? yield* answeringAt(urls)
        : yield* answeringAs(
            urls,
            input.expectedEnvironmentId,
            input.expectedLabel ?? input.expectedEnvironmentId,
          );
    // Anything can answer as a linked machine, so an address alone renews its
    // link only where the link already reaches it, and relinking never moves
    // it. `relocate` follows a peer only to a port near the link's own.
    if (input.expectedEnvironmentId === undefined) {
      const row = yield* readRow(peer.environmentId);
      const existing = Option.isSome(row) ? yield* toLink(row.value) : undefined;
      if (
        existing !== undefined &&
        DateTime.isGreaterThan(existing.expiresAt, yield* DateTime.now) &&
        !existing.urls.includes(primary)
      ) {
        return yield* new PeerLinkError({
          reason: "pairing_rejected",
          message: `${primary} answers as ${existing.label}, which is already linked at another address. If ${existing.label} moved, forget that link first.`,
        });
      }
    }
    const self = yield* environment.getDescriptor;
    if (peer.environmentId === self.environmentId) {
      return yield* new PeerLinkError({
        reason: "self",
        message: "That address is this environment.",
      });
    }
    if (!linkLimitsHold(peer)) {
      return yield* new PeerLinkError({
        reason: "incompatible",
        message: `${peer.label} runs a Weavewing version that cannot keep a linked agent's limits. Update it, then link again.`,
      });
    }
    // Linking again ends the earlier link first, so a link moved to a lower level never leaves its
    // higher one live there. If the new sign-in then fails, there is no link: losing access is the
    // safe way to fail.
    const endedEarlier = yield* endEarlierLink(peer.environmentId);
    const issued = yield* signIn(
      primary,
      input,
      `Linked environment · ${self.label}`,
      self.environmentId,
    ).pipe(
      Effect.mapError((error) =>
        endedEarlier
          ? new PeerLinkError({
              reason: error.reason,
              message: `The earlier link to ${peer.label} was ended, and linking again failed: ${error.message} Link again with a new pairing code from ${peer.label}.`,
            })
          : error,
      ),
    );
    const now = yield* DateTime.now;
    const linked: PeerLink = {
      environmentId: peer.environmentId,
      label: peer.label,
      urls: origins,
      access: input.access,
      linkedAt: now,
      expiresAt: DateTime.add(now, {
        seconds: Math.min(issued.expires_in, MAX_LINK_LIFETIME_SECONDS),
      }),
      lastReachedAt: now,
      lastError: null,
    };
    // The token goes under a name of its own before the row points at it,
    // so the row and its token are replaced together.
    const secretName = yield* newSecretName;
    yield* secrets
      .set(secretName, new TextEncoder().encode(issued.access_token))
      .pipe(Effect.catch(failStorage));
    // A token no row names could never be removed.
    const previous = yield* Effect.gen(function* () {
      const urlsJson = yield* encodeUrls(origins).pipe(Effect.catch(failStorage));
      const previous = yield* readRow(peer.environmentId);
      yield* sql`
        INSERT INTO peer_environment_links (
          environment_id, secret_name, label, urls_json, access, linked_at, expires_at,
          last_reached_at, last_error, fenced, lifetime_seconds
        ) VALUES (
          ${linked.environmentId}, ${secretName}, ${linked.label}, ${urlsJson}, ${linked.access},
          ${DateTime.formatIso(linked.linkedAt)}, ${DateTime.formatIso(linked.expiresAt)},
          ${DateTime.formatIso(now)}, NULL, 1, ${storedLifetimeSeconds(issued.expires_in)}
        )
        ON CONFLICT (environment_id) DO UPDATE SET
          secret_name = excluded.secret_name,
          fenced = excluded.fenced,
          label = excluded.label,
          urls_json = excluded.urls_json,
          access = excluded.access,
          linked_at = excluded.linked_at,
          expires_at = excluded.expires_at,
          last_reached_at = excluded.last_reached_at,
          last_error = NULL,
          lifetime_seconds = excluded.lifetime_seconds
      `.pipe(Effect.catch(failStorage));
      return previous;
    }).pipe(Effect.onError(() => secrets.remove(secretName).pipe(Effect.ignore)));
    if (Option.isSome(previous) && previous.value.secret_name !== secretName) {
      yield* secrets.remove(previous.value.secret_name).pipe(Effect.ignore);
    }
    return linked;
  }, linking.withPermits(1));

  /** A peer's label follows its machine name, so the link takes the one its own address answers with. */
  const withLabel = (link: PeerLink, label: string) =>
    label === link.label
      ? Effect.succeed(link)
      : sql`
          UPDATE peer_environment_links SET label = ${label}
          WHERE environment_id = ${link.environmentId}
        `.pipe(Effect.ignoreCause({ log: true }), Effect.as({ ...link, label }));

  /**
   * The peer at a port near one of the link's addresses it would send the token
   * to, for when none answers as it. A nearby port shares that address's scheme
   * and host. The link keeps the port that answers in place of those it replaces.
   */
  const relocate = Effect.fn("PeerLinks.relocate")(function* (link: PeerLink) {
    const trusted = yield* Effect.filter(link.urls, (url) =>
      peerOrigin(url, tailnetAddresses).pipe(Effect.isSuccess),
    );
    const nearby = nearbyOrigins(trusted);
    // A nearby port is only a guess, so a dropped request there gets no second try.
    const found = yield* firstAnswering(nearby, link.environmentId, 0).pipe(
      Effect.timeoutOption(LIST_PROBE_TIMEOUT),
      Effect.map(Option.flatten),
    );
    if (Option.isNone(found)) return Option.none();
    const urls = [
      found.value.url,
      ...link.urls.filter((url) => !nearbyOrigins([url]).includes(found.value.url)),
    ];
    // A relink in the meantime chose its own addresses, so they stay.
    yield* Effect.gen(function* () {
      const before = yield* encodeUrls(link.urls);
      const after = yield* encodeUrls(urls);
      yield* sql`
        UPDATE peer_environment_links SET urls_json = ${after}
        WHERE environment_id = ${link.environmentId} AND urls_json = ${before}
      `;
    }).pipe(Effect.ignoreCause({ log: true }));
    return Option.some({ ...found.value, link: { ...link, urls } });
  });

  const statusOf = Effect.fn("PeerLinks.statusOf")(function* (
    link: PeerLink,
    now: DateTime.Utc,
  ): Effect.fn.Return<PeerLinkSummary> {
    if (DateTime.isLessThanOrEqualTo(link.expiresAt, now)) return { ...link, status: "expired" };
    if (link.lastError === LINK_CREDENTIAL_REFUSED) return { ...link, status: "unauthorized" };
    const direct = yield* firstAnswering(link.urls, link.environmentId).pipe(
      Effect.timeoutOption(LIST_PROBE_TIMEOUT),
      Effect.map(Option.flatten),
    );
    const answered = Option.isSome(direct)
      ? Option.some({ ...direct.value, link })
      : yield* relocate(link);
    if (Option.isNone(answered)) return { ...link, status: "unreachable" };
    const { peer } = answered.value;
    return {
      ...(yield* withLabel(answered.value.link, peer.label)),
      status: "reachable",
      capabilities: peer.capabilities,
    };
  });

  const list: PeerLinks["Service"]["list"] = Effect.gen(function* () {
    const links = yield* Effect.forEach(yield* readRows, toLink);
    const now = yield* DateTime.now;
    const denial = yield* policyDenial;
    if (denial !== undefined) {
      return links.map((link) => ({
        ...link,
        status: DateTime.isLessThanOrEqualTo(link.expiresAt, now) ? "expired" : "unreachable",
        lastError: denial,
      }));
    }
    return yield* Effect.forEach(links, (link) => statusOf(link, now), {
      concurrency: "unbounded",
    });
  });

  const get: PeerLinks["Service"]["get"] = (environmentId) =>
    readRow(environmentId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeedNone,
          onSome: (row) => Effect.asSome(toLink(row)),
        }),
      ),
    );

  const endSessionThere = Effect.fn("PeerLinks.endSessionThere")(
    function* (environmentId: EnvironmentId) {
      const row = yield* readRow(environmentId);
      if (Option.isNone(row)) return;
      const token = yield* secrets.get(row.value.secret_name);
      if (Option.isNone(token)) return;
      const link = yield* toLink(row.value);
      const found = yield* firstAnswering(yield* credentialOrigins(link), environmentId).pipe(
        Effect.timeoutOption(LIST_PROBE_TIMEOUT),
        Effect.map(Option.flatten),
      );
      if (Option.isSome(found)) {
        yield* revokeAt(found.value.url, new TextDecoder().decode(token.value), found.value.peer);
      }
    },
    (effect) => Effect.ignore(effect),
  );

  const unlink: PeerLinks["Service"]["unlink"] = Effect.fn("PeerLinks.unlink")(
    function* (environmentId) {
      // The peer ends the session too when it answers as itself, so forgetting a link leaves
      // nothing live there. Forgetting never waits on it: a peer that is gone keeps no one out.
      yield* endSessionThere(environmentId);
      const deleted = yield* sql<{ secret_name: string }>`
        DELETE FROM peer_environment_links WHERE environment_id = ${environmentId}
        RETURNING secret_name
      `.pipe(Effect.catch(failStorage));
      for (const row of deleted) {
        yield* secrets.remove(row.secret_name).pipe(Effect.catch(failStorage));
      }
      return deleted.length > 0;
    },
  );

  const resolve: PeerLinks["Service"]["resolve"] = Effect.fn("PeerLinks.resolve")(
    function* (environmentId) {
      const denial = yield* policyDenial;
      if (denial !== undefined) {
        return yield* new PeerLinkError({ reason: "disabled", message: denial });
      }
      // A linked computer knows no profiles and counts as the first one.
      const caller = yield* agentHome(sql).pipe(Effect.catch(failStorage));
      if (caller?.homeProfileId !== undefined) {
        return yield* new PeerLinkError({
          reason: "incompatible",
          message:
            "Linked computers can't be reached from this profile. Only threads of the first profile can work there.",
        });
      }
      const notLinked = new PeerLinkError({
        reason: "unknown_link",
        message: `This environment is not linked to ${environmentId}. weave_environment_links lists the linked ones.`,
      });
      const row = yield* readRow(environmentId);
      if (Option.isNone(row)) return yield* notLinked;
      const link = yield* toLink(row.value);
      if (DateTime.isLessThanOrEqualTo(link.expiresAt, yield* DateTime.now)) {
        return yield* new PeerLinkError({
          reason: "expired",
          message: `The link to ${link.label} expired. Link it again with a new pairing code from ${link.label}.`,
        });
      }
      const stored = yield* secrets.get(row.value.secret_name).pipe(Effect.catch(failStorage));
      if (Option.isNone(stored)) {
        // An unlink between the two reads removes the row before its secret.
        if (Option.isNone(yield* readRow(environmentId))) return yield* notLinked;
        return yield* new PeerLinkError({
          reason: "unknown_link",
          message: `The link to ${link.label} lost its credential. Link it again.`,
        });
      }
      const urls = yield* credentialOrigins(link);
      // The token goes only to an address that still answers as this peer,
      // so one that now answers as another machine never receives it.
      const direct = yield* firstAnswering(urls, environmentId);
      const answered = Option.isSome(direct)
        ? Option.some({ ...direct.value, link })
        : yield* relocate(link);
      if (Option.isNone(answered)) {
        return yield* new PeerLinkError({
          reason: "unreachable",
          message: `${link.label} did not answer at ${urls.join(", ")} or a port near it. Check that it is running and that this machine can reach it; if it moved to another machine or address, link it again with a pairing code from there.`,
        });
      }
      const { url, peer } = answered.value;
      // A link made before the peer had to fence linked work, or a peer moved
      // back to such a version, would carry work past those limits.
      if (!linkLimitsHold(peer)) {
        return yield* new PeerLinkError({
          reason: "incompatible",
          message: `${link.label} runs a Weavewing version that cannot keep a linked agent's limits. Update it, then link again.`,
        });
      }
      return {
        link: yield* withLabel(answered.value.link, peer.label),
        url,
        token: new TextDecoder().decode(stored.value),
        secretName: row.value.secret_name,
        capabilities: peer.capabilities,
      };
    },
  );

  /**
   * The peer extends the link's session each time it accepts it, so an
   * accepted call moves the link's expiry the same way.
   */
  const extendedExpiry = Effect.fn("PeerLinks.extendedExpiry")(function* (
    resolved: ResolvedPeerLink,
    now: DateTime.Utc,
  ) {
    const row = yield* readRow(resolved.link.environmentId);
    if (Option.isNone(row) || row.value.secret_name !== resolved.secretName) return undefined;
    const { lifetime_seconds: lifetimeSeconds, expires_at: storedExpiresAt, fenced } = row.value;
    if (fenced !== 1 || lifetimeSeconds === null || lifetimeSeconds <= 0) return undefined;
    // No check against `now`: a call the peer accepted before the expiry may
    // finish after it, and the peer has already extended its session.
    const extended = DateTime.add(now, { seconds: lifetimeSeconds });
    if (
      !DateTime.isLessThan(
        DateTime.makeUnsafe(storedExpiresAt),
        DateTime.subtract(extended, { milliseconds: Duration.toMillis(LINK_EXTENSION_STEP) }),
      )
    ) {
      return undefined;
    }
    return { from: storedExpiresAt, to: DateTime.formatIso(extended) };
  });

  const recordOutcome: PeerLinks["Service"]["recordOutcome"] = (resolved, outcome) =>
    DateTime.now.pipe(
      Effect.flatMap((now) =>
        outcome.error === null
          ? extendedExpiry(resolved, now).pipe(
              Effect.flatMap(
                (extension) => sql`
                  UPDATE peer_environment_links
                  SET last_reached_at = ${DateTime.formatIso(now)}, last_error = NULL
                  ${
                    extension === undefined
                      ? sql``
                      : sql`, expires_at = CASE WHEN expires_at = ${extension.from}
                          THEN ${extension.to} ELSE expires_at END`
                  }
                  WHERE environment_id = ${resolved.link.environmentId}
                    AND secret_name = ${resolved.secretName}
                `,
              ),
            )
          : sql`
              UPDATE peer_environment_links
              SET last_error = CASE WHEN last_error = ${LINK_CREDENTIAL_REFUSED}
                THEN last_error ELSE ${outcome.error} END
              WHERE environment_id = ${resolved.link.environmentId}
                AND secret_name = ${resolved.secretName}
            `,
      ),
      Effect.asVoid,
      Effect.ignoreCause({ log: true }),
    );

  return PeerLinks.of({
    enabled,
    link,
    list,
    get,
    unlink,
    resolve,
    recordOutcome,
  });
});

export const layer = Layer.effect(PeerLinks, make);
