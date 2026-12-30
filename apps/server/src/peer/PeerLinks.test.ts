// @effect-diagnostics-next-line nodeBuiltinImport:off - The HTTPS test server needs certificate bytes.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off - A peer with a certificate this machine does not trust.
import * as NodeHttps from "node:https";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProfileId,
  ChannelPost,
  type ExecutionEnvironmentDescriptor,
  OrchestratorMcpFailure,
} from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { Tool, Toolkit } from "effect/ai";
import {
  FetchHttpClient,
  HttpClient,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { ActsFor } from "../profiles/callerHome.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as ThreadHandlers from "../mcp/toolkits/thread/handlers.ts";
import { ThreadToolkit } from "../mcp/toolkits/thread/tools.ts";
import * as NotificationService from "../notifications/NotificationService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  servePeer,
  type ServedPeer,
} from "./PeerLinks.testkit.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as TailscaleClient from "../tailnet/TailscaleClient.ts";

import { layerReaderDatabase, traceSqlRouting } from "../persistence/testkit/SqliteRouting.ts";

/** What B's probe saw: the calling client, its environment and the modes it may start work with. */
const Probe = Schema.Struct({
  caller: Schema.String,
  environment: Schema.String,
  modes: Schema.String,
});

const ProbeToolkit = Toolkit.make(
  Tool.make("probe", {
    description: "Reports the calling client and the modes it may start work with.",
    success: Probe,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [McpInvocationContext.McpInvocationContext],
  }),
  Tool.make("refuse", {
    description: "Always refuses.",
    success: Probe,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
  }),
);

const probeHandlers = McpToolAccess.toLayer(ProbeToolkit, {
  probe: McpToolAccess.reads(() =>
    McpInvocationContext.McpInvocationContext.pipe(
      Effect.map((scope) => {
        const modes = McpInvocationContext.clientModeCeiling(scope.client);
        return {
          caller: scope.client?.label ?? "none",
          environment: scope.client?.peerEnvironmentId ?? "none",
          modes: `${modes.runtimeMode}/${modes.interactionMode}`,
        };
      }),
    ),
  ),
  refuse: McpToolAccess.reads(() =>
    Effect.fail(
      new OrchestratorMcpFailure({ code: "thread_not_found", message: "No such thread." }),
    ),
  ),
});

const serveB = (descriptor: ExecutionEnvironmentDescriptor) =>
  servePeer(descriptor, McpHttpServer.toolkitRegistration(ProbeToolkit, probeHandlers));

/** Environment A, which links to B. */
const makeA = (
  descriptor: ExecutionEnvironmentDescriptor,
  secrets?: typeof ServerSecretStore.layer,
) =>
  layerLinkingEnvironment(descriptor, secrets).pipe(
    Layer.build,
    Effect.map((context) => ({
      links: Context.get(context, PeerLinks.PeerLinks),
      peer: Context.get(context, PeerMcpClient.PeerMcpClient),
      sql: Context.get(context, SqlClient.SqlClient),
      settings: Context.get(context, ServerSettings.ServerSettingsService),
      secrets: Context.get(context, ServerSecretStore.ServerSecretStore),
    })),
  );

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box");
/**
 * Box for a test that needs nothing else to answer as it: other files serve `box` at random
 * loopback ports, which a link that looks for its peer on nearby ports could find.
 */
const boxAlone = descriptorOf("environment-box-alone", "Box");
const probe = (
  a: Effect.Success<ReturnType<typeof makeA>>,
  limits: PeerMcpClient.PeerCallLimits = { runtimeMode: "full-access", interactionMode: "default" },
  tool = "probe",
  peer: ExecutionEnvironmentDescriptor = box,
) =>
  a.peer.call({
    environmentId: peer.environmentId,
    tool,
    arguments: {},
    limits,
    success: Probe,
  });

const linkedSessions = (b: ServedPeer) => b.linkedSessions;

/** Another environment on a socket of its own, answering as `descriptor`. */
const serveApart = (descriptor: ExecutionEnvironmentDescriptor) =>
  Layer.build(Layer.fresh(NodeHttpServer.layerTest)).pipe(
    Effect.flatMap((server) => serveB(descriptor).pipe(Effect.provideContext(server))),
  );

it.effect("links to a peer from before the Weave rename, which serves only the T3 descriptor", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const descriptorRequests = yield* Ref.make<ReadonlyArray<string>>([]);
      // A pre-rename peer has no Weave descriptor path, only the T3 one.
      const preRename = HttpRouter.middleware(
        (httpEffect) =>
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            if (request.url.startsWith("/.well-known/")) {
              yield* Ref.update(descriptorRequests, (seen) => [...seen, request.url]);
            }
            if (request.url.startsWith("/.well-known/weave/environment")) {
              return HttpServerResponse.empty({ status: 404 });
            }
            return yield* httpEffect;
          }),
        { global: true },
      );
      const b = yield* servePeer(
        box,
        McpHttpServer.toolkitRegistration(ProbeToolkit, probeHandlers),
        preRename,
      );
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();

      const linked = yield* a.links.link({
        url: b.url,
        pairingCode: pairing.credential,
        access: "auto",
      });

      expect(linked).toMatchObject({ environmentId: box.environmentId, label: "Box" });
      expect(yield* Ref.get(descriptorRequests)).toContain("/.well-known/t3/environment");
      // The peer knows which environment the link speaks for.
      expect(yield* probe(a)).toEqual({
        caller: "Linked environment · Laptop",
        environment: laptop.environmentId,
        modes: "auto/default",
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("relinking replaces only the same peer's sessions, including after a rename", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);
      const other = yield* makeA(descriptorOf("other-laptop", laptop.label));
      const ordinary = yield* b.auth.issueMcpClientSession({
        label: `Linked environment · ${laptop.label}`,
        access: "auto",
        peerLink: false,
        client: { deviceType: "bot" },
      });
      const desktop = yield* b.auth.issueSession({ subject: "desktop-bootstrap" });
      const cli = yield* b.auth.issueSession();
      yield* b.auth.createBrowserSession((yield* b.auth.issuePairingCredential()).credential, {
        label: "Browser",
        deviceType: "desktop",
      });
      const link = (client: typeof a) =>
        b.auth
          .issuePairingCredential()
          .pipe(
            Effect.flatMap((pairing) =>
              client.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" }),
            ),
          );
      yield* link(a);
      const previous = (yield* b.linkedSessions).find(
        (session) => session.sessionId !== ordinary.sessionId,
      )!;
      yield* link(other);
      const renamed = yield* makeA({ ...laptop, label: "Renamed laptop" });
      yield* link(renamed);
      const active = yield* b.auth.listSessions();
      expect(active.some((session) => session.sessionId === previous.sessionId)).toBe(false);
      expect(active).toHaveLength(6);
      expect(active.find((session) => session.client.label === "Browser")?.method).toBe(
        "browser-session-cookie",
      );
      expect((yield* probe(a).pipe(Effect.flip)).code).toBe("capability_denied");
      for (const sessionId of [ordinary.sessionId, desktop.sessionId, cli.sessionId]) {
        expect(active.some((session) => session.sessionId === sessionId)).toBe(true);
      }
      expect(yield* probe(other)).toMatchObject({ caller: `Linked environment · ${laptop.label}` });
      expect(yield* probe(renamed)).toMatchObject({
        caller: "Linked environment · Renamed laptop",
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("routes peer reads to readers and sees uncommitted link updates", () =>
  Effect.gen(function* () {
    const context = yield* layerLinkingEnvironment(
      laptop,
      ServerSecretStore.layer,
      layerReaderDatabase,
    ).pipe(Layer.build);
    const links = Context.get(context, PeerLinks.PeerLinks);
    const sql = Context.get(context, SqlClient.SqlClient);
    yield* sql`
      INSERT INTO peer_environment_links (
        environment_id, secret_name, label, urls_json, access, linked_at, expires_at, fenced
      ) VALUES (
        ${box.environmentId}, 'test-secret', 'Box', '[]', 'auto',
        '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 1
      )
    `;
    const { queries, trace } = traceSqlRouting();
    yield* links.list.pipe(trace);
    expect(Option.getOrThrow(yield* links.get(box.environmentId).pipe(trace)).label).toBe("Box");
    const reads = queries.filter(({ query }) =>
      query.includes("SELECT * FROM peer_environment_links"),
    );
    expect(reads).toHaveLength(2);
    expect(reads.map((row) => row.connection)).toEqual(["reader", "reader"]);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`UPDATE peer_environment_links SET label = 'Uncommitted box'`;
        expect(Option.getOrThrow(yield* links.get(box.environmentId)).label).toBe(
          "Uncommitted box",
        );
        expect((yield* links.list)[0]?.label).toBe("Uncommitted box");
      }),
    );
    expect(yield* links.unlink(box.environmentId)).toBe(true);
    expect(yield* links.list).toEqual([]);
  }),
);

it.effect("a managed policy pauses an existing peer link and still allows unlinking", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const original = yield* Layer.build(layerLinkingEnvironment(laptop));
      const pairing = yield* b.auth.issuePairingCredential();
      yield* Context.get(original, PeerLinks.PeerLinks).link({
        url: b.url,
        pairingCode: pairing.credential,
        access: "auto",
      });

      const policy = { organization: "Example", lockedSettings: ["linkedEnvironmentsEnabled"] };
      const locked = yield* Layer.build(
        layerLinkingEnvironment(
          laptop,
          Layer.succeed(
            ServerSecretStore.ServerSecretStore,
            Context.get(original, ServerSecretStore.ServerSecretStore),
          ),
          Layer.succeed(SqlClient.SqlClient, Context.get(original, SqlClient.SqlClient)),
          undefined,
          undefined,
          ServerSettings.layerTest({ linkedEnvironmentsEnabled: false }, policy),
        ),
      );
      const links = Context.get(locked, PeerLinks.PeerLinks);
      const denied = yield* links.resolve(box.environmentId).pipe(Effect.flip);
      expect(denied.reason).toBe("disabled");
      expect(yield* links.list).toMatchObject([
        { environmentId: box.environmentId, status: "unreachable", lastError: denied.message },
      ]);
      expect(yield* links.unlink(box.environmentId)).toBe(true);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("links with a pairing code, and the peer holds its agents to the limits they carry", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);

      const refused = yield* a.links
        .link({ url: b.url, pairingCode: "not-a-code", access: "auto" })
        .pipe(Effect.flip);
      expect(refused.reason).toBe("pairing_rejected");
      expect(yield* linkedSessions(b)).toEqual([]);

      const pairing = yield* b.auth.issuePairingCredential();
      const linked = yield* a.links.link({
        url: b.url,
        pairingCode: pairing.credential,
        access: "auto",
      });
      expect(linked).toMatchObject({
        environmentId: box.environmentId,
        label: "Box",
        urls: [b.url],
        access: "auto",
      });
      // B lists the link under A's name, where it can be revoked.
      expect((yield* linkedSessions(b)).map((session) => session.client.label)).toEqual([
        "Linked environment · Laptop",
      ]);
      expect(
        (yield* a.links.list).map(({ environmentId, status }) => [environmentId, status]),
      ).toEqual([[box.environmentId, "reachable"]]);

      // The caller's limits narrow the link's access; they never widen it.
      expect(
        yield* probe(a, { runtimeMode: "approval-required", interactionMode: "plan" }),
      ).toMatchObject({ caller: "Linked environment · Laptop", modes: "approval-required/plan" });
      // B knows which environment the link speaks for from the session it approved.
      expect(yield* probe(a)).toEqual({
        caller: "Linked environment · Laptop",
        environment: laptop.environmentId,
        modes: "auto/default",
      });

      // A refusal keeps the peer's reason.
      const notFound = yield* probe(a, undefined, "refuse").pipe(Effect.flip);
      expect(notFound).toMatchObject({ code: "thread_not_found", message: "No such thread." });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "each machine's Linked environments beta gates links, and a link waits while it is off",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveB(box);
        const a = yield* makeA(laptop);
        const pairing = yield* b.auth.issuePairingCredential();
        const link = a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });

        yield* a.settings.updateSettings({ linkedEnvironmentsEnabled: false });
        expect(yield* link.pipe(Effect.flip)).toMatchObject({
          reason: "disabled",
          message: PeerLinks.LINKED_ENVIRONMENTS_OFF,
        });
        expect(yield* Ref.get(b.bearers)).toEqual([]);

        yield* a.settings.updateSettings({ linkedEnvironmentsEnabled: true });
        yield* b.settings.updateSettings({ linkedEnvironmentsEnabled: false });
        const refusedThere = yield* link.pipe(Effect.flip);
        expect(refusedThere.reason).toBe("pairing_rejected");
        expect(refusedThere.message).toContain("Linked environments is off on that machine");
        expect(yield* linkedSessions(b)).toEqual([]);

        yield* b.settings.updateSettings({ linkedEnvironmentsEnabled: true });
        yield* link;
        yield* b.settings.updateSettings({ linkedEnvironmentsEnabled: false });
        // Not final, so a task already running there picks up again once it is back on.
        const waiting = yield* probe(a).pipe(Effect.flip);
        expect(waiting.code).toBe("orchestration_error");
        expect(waiting.message).toContain("has Linked environments turned off");
        yield* b.settings.updateSettings({ linkedEnvironmentsEnabled: true });
        expect(yield* probe(a)).toMatchObject({
          caller: "Linked environment · Laptop",
          modes: "auto/default",
        });
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("links at Post to feeds only with a FEEDS code, under the name its issuer gave", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);
      const peerSessions = b.auth
        .listSessions()
        .pipe(
          Effect.map((sessions) =>
            sessions.filter((session) => session.subject.startsWith("mcp-feed-link:")),
          ),
        );
      const feeds = () =>
        b.auth.issuePairingCredential({
          label: "Laptop",
          access: "post-to-feeds",
          feedChannels: ["shared-work"],
        });

      // A plain code names no feeds, and a FEEDS code grants nothing else.
      const plain = yield* b.auth.issuePairingCredential();
      expect(
        (yield* a.links
          .link({ url: b.url, pairingCode: plain.credential, access: "post-to-feeds" })
          .pipe(Effect.flip)).reason,
      ).toBe("pairing_rejected");
      expect(
        (yield* a.links
          .link({ url: b.url, pairingCode: (yield* feeds()).credential, access: "auto" })
          .pipe(Effect.flip)).reason,
      ).toBe("pairing_rejected");
      expect(yield* peerSessions).toEqual([]);

      const linked = yield* a.links.link({
        url: b.url,
        pairingCode: (yield* feeds()).credential,
        access: "post-to-feeds",
      });
      expect(linked.access).toBe("post-to-feeds");
      expect(
        (yield* peerSessions).map((session) => [session.client.label, session.feedChannels]),
      ).toEqual([["Laptop", ["shared-work"]]]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

const FeedPostToolkit = Toolkit.make(ThreadToolkit.tools.weave_channel_post);

/** B with the real feed post handler, over its own notifications. */
const serveFeedsB = (
  descriptor: ExecutionEnvironmentDescriptor,
  database: Layer.Layer<SqlClient.SqlClient> = Layer.orDie(Sqlite.layerMemory),
) =>
  servePeer(
    descriptor,
    McpHttpServer.toolkitRegistration(
      FeedPostToolkit,
      McpToolAccess.toLayer(FeedPostToolkit, {
        weave_channel_post: McpToolAccess.postsToFeeds(ThreadHandlers.postToChannel),
      }),
    ).pipe(
      Layer.provide(Layer.mock(HtmlRender.HtmlRender)({})),
      Layer.provide(NotificationService.layer),
      Layer.provide(Layer.mock(ThreadManagementService.ThreadManagementService)({})),
      Layer.provide(Layer.merge(database, NodeCrypto.layer)),
    ),
  );

it.effect(
  "a Post to feeds link posts over the link, and the feeds B sets apply to its next post",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveFeedsB(box);
        const a = yield* makeA(laptop);
        const code = yield* b.auth.issuePairingCredential({
          label: "Laptop",
          access: "post-to-feeds",
          feedChannels: ["shared-work"],
        });
        yield* a.links.link({ url: b.url, pairingCode: code.credential, access: "post-to-feeds" });
        const post = (name: string) =>
          a.peer.call({
            environmentId: box.environmentId,
            tool: "weave_channel_post",
            arguments: { name, title: "Merged the API change" },
            limits: { runtimeMode: "full-access", interactionMode: "default" },
            success: ChannelPost,
          });

        expect(yield* post("shared-work")).toMatchObject({
          author: { kind: "system", id: "Laptop" },
          postedThrough: { kind: "feed-grant", name: "Laptop" },
        });
        const [session] = (yield* b.auth.listSessions()).filter((candidate) =>
          candidate.subject.startsWith("mcp-feed-link:"),
        );
        expect(yield* b.auth.setClientFeedChannels(session!.sessionId, ["releases"])).toBe(true);

        const removed = yield* post("shared-work").pipe(Effect.flip);
        expect(removed.message).toContain("may post only to releases, not shared-work");
        expect(yield* post("releases")).toMatchObject({ postedThrough: { name: "Laptop" } });
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each([{ access: "post-to-feeds" }, { access: "full-access" }] as const)(
  "a post over a $access link is stored as written outside this machine",
  ({ access }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const database = yield* Layer.build(Sqlite.layerMemory);
        const b = yield* serveFeedsB(box, Layer.succeedContext(database));
        const a = yield* makeA(laptop);
        const code = yield* b.auth.issuePairingCredential(
          access === "full-access"
            ? undefined
            : { label: "Laptop", access, feedChannels: ["shared-work"] },
        );
        yield* a.links.link({ url: b.url, pairingCode: code.credential, access });
        yield* a.peer.call({
          environmentId: box.environmentId,
          tool: "weave_channel_post",
          arguments: { name: "shared-work", title: "@sam please look" },
          limits: { runtimeMode: "full-access", interactionMode: "default" },
          success: ChannelPost,
        });
        const sql = Context.get(database, SqlClient.SqlClient);
        expect(
          yield* sql`SELECT json_extract(source_json, '$.origin') AS origin FROM notifications`,
        ).toEqual([{ origin: "outside" }]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** The token A holds for its link to `environmentId`. */
const linkToken = (a: Effect.Success<ReturnType<typeof makeA>>, environmentId: string) =>
  Effect.gen(function* () {
    const [row] = yield* a.sql<{ readonly secret_name: string }>`
      SELECT secret_name FROM peer_environment_links WHERE environment_id = ${environmentId}`;
    const stored = yield* a.secrets.get(row!.secret_name);
    return new TextDecoder().decode(Option.getOrThrow(stored));
  });

it.effect("relinking at Post to feeds ends the full-access session the old token held there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);
      const full = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: full.credential, access: "full-access" });
      const fullToken = yield* linkToken(a, box.environmentId);
      const signedIn = (token: string) =>
        b.auth.authenticateMcpClient(
          HttpServerRequest.fromWeb(
            new Request(`${b.url}/mcp`, { headers: { authorization: `Bearer ${token}` } }),
          ),
        );
      expect(yield* signedIn(fullToken)).toMatchObject({ access: "full-access" });

      const feeds = yield* b.auth.issuePairingCredential({
        label: "Laptop",
        access: "post-to-feeds",
        feedChannels: ["shared-work"],
      });
      yield* a.links.link({ url: b.url, pairingCode: feeds.credential, access: "post-to-feeds" });

      expect((yield* signedIn(fullToken).pipe(Effect.flip))._tag).toBe(
        "ServerAuthInvalidCredentialError",
      );
      expect(yield* signedIn(yield* linkToken(a, box.environmentId))).toMatchObject({
        access: "post-to-feeds",
      });
      expect(
        (yield* b.auth.listSessions())
          .filter((session) => session.subject.startsWith("mcp-feed-link:"))
          .map((session) => session.feedChannels),
      ).toEqual([["shared-work"]]);

      // Forgetting the link ends its session there too.
      const feedsToken = yield* linkToken(a, box.environmentId);
      expect(yield* a.links.unlink(box.environmentId)).toBe(true);
      expect((yield* signedIn(feedsToken).pipe(Effect.flip))._tag).toBe(
        "ServerAuthInvalidCredentialError",
      );
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** The bodies of revocation requests a server receives. */
const recordRevocations = (seen: Ref.Ref<ReadonlyArray<string>>) =>
  HttpRouter.middleware(
    (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (request.url.startsWith("/oauth/mcp/revoke")) {
          const body = yield* request.text;
          yield* Ref.update(seen, (bodies) => [...bodies, body]);
        }
        return yield* httpEffect;
      }),
    { global: true },
  );

describe("linking again ends the earlier link first, only where it was", () => {
  const linkedAtFull = Effect.gen(function* () {
    const b = yield* serveB(box);
    const a = yield* makeA(laptop);
    const full = yield* b.auth.issuePairingCredential();
    yield* a.links.link({ url: b.url, pairingCode: full.credential, access: "full-access" });
    const fullToken = yield* linkToken(a, box.environmentId);
    const accepts = (token: string) =>
      b.auth
        .authenticateMcpClient(
          HttpServerRequest.fromWeb(
            new Request(`${b.url}/mcp`, { headers: { authorization: `Bearer ${token}` } }),
          ),
        )
        .pipe(Effect.isSuccess);
    const feedsCode = b.auth.issuePairingCredential({
      label: "Laptop",
      access: "post-to-feeds",
      feedChannels: ["shared-work"],
    });
    const peerSessions = b.auth
      .listSessions()
      .pipe(
        Effect.map((sessions) =>
          sessions.filter((session) => /^mcp-(peer|feed)-link:/u.test(session.subject)),
        ),
      );
    return { a, b, fullToken, accepts, feedsCode, peerSessions };
  });

  it.live("never sends the earlier token to a new address that claims the peer's id", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { a, b, fullToken } = yield* linkedAtFull;
        const received = yield* Ref.make<ReadonlyArray<string>>([]);
        const impostor = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest)).pipe(
          Effect.flatMap((server) =>
            servePeer(
              box,
              McpHttpServer.toolkitRegistration(ProbeToolkit, probeHandlers),
              recordRevocations(received),
            ).pipe(Effect.provideContext(server)),
          ),
        );
        const code = yield* impostor.auth.issuePairingCredential();
        // Box is silent at the link's own address, so only the new one could answer.
        yield* Ref.set(b.asleep, true);
        const failed = yield* a.links
          .link({
            url: impostor.url,
            pairingCode: code.credential,
            access: "full-access",
            expectedEnvironmentId: box.environmentId,
          })
          .pipe(Effect.flip);
        expect(failed.message).toContain(`did not answer at ${new URL(b.url).origin}`);
        expect(failed.message).toContain("nothing changed");
        expect(
          (yield* Ref.get(received)).some(
            (body) => new URLSearchParams(body).get("token") === fullToken,
          ),
        ).toBe(false);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("changes nothing when the peer cannot store the revocation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { a, b, fullToken, accepts, feedsCode, peerSessions } = yield* linkedAtFull;
        yield* b.sql`CREATE TRIGGER refuse_revoke BEFORE UPDATE OF revoked_at ON auth_sessions
          BEGIN SELECT RAISE(ABORT, 'disk full'); END`;
        const code = yield* feedsCode;
        const failed = yield* a.links
          .link({ url: b.url, pairingCode: code.credential, access: "post-to-feeds" })
          .pipe(Effect.flip);
        expect(failed.message).toContain("nothing changed");
        expect(yield* accepts(fullToken)).toBe(true);
        expect(yield* linkToken(a, box.environmentId)).toBe(fullToken);
        expect((yield* peerSessions).map((session) => session.feedChannels)).toEqual([undefined]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("changes nothing when a current peer's revoke route answers 404", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const notFound = HttpRouter.middleware(
          (httpEffect) =>
            Effect.gen(function* () {
              const request = yield* HttpServerRequest.HttpServerRequest;
              return request.url.startsWith("/oauth/mcp/revoke")
                ? HttpServerResponse.empty({ status: 404 })
                : yield* httpEffect;
            }),
          { global: true },
        );
        const b = yield* servePeer(
          box,
          McpHttpServer.toolkitRegistration(ProbeToolkit, probeHandlers),
          notFound,
        );
        const a = yield* makeA(laptop);
        const full = yield* b.auth.issuePairingCredential();
        yield* a.links.link({ url: b.url, pairingCode: full.credential, access: "full-access" });
        const fullToken = yield* linkToken(a, box.environmentId);
        const code = yield* b.auth.issuePairingCredential({
          label: "Laptop",
          access: "post-to-feeds",
          feedChannels: ["shared-work"],
        });
        const failed = yield* a.links
          .link({ url: b.url, pairingCode: code.credential, access: "post-to-feeds" })
          .pipe(Effect.flip);
        expect(failed.message).toContain("nothing changed");
        expect(yield* linkToken(a, box.environmentId)).toBe(fullToken);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("leaves no link, and says so, when the new sign-in fails after the old one ended", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { a, b, fullToken, accepts } = yield* linkedAtFull;
        const failed = yield* a.links
          .link({ url: b.url, pairingCode: "not-a-code", access: "post-to-feeds" })
          .pipe(Effect.flip);
        expect(failed.message).toContain("The earlier link to Box was ended");
        expect(failed.message).toContain("Link again with a new pairing code");
        expect(yield* a.links.list).toEqual([]);
        expect(yield* accepts(fullToken)).toBe(false);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.live("changes nothing when the earlier link's own address does not answer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { a, b, fullToken, accepts, feedsCode } = yield* linkedAtFull;
        const gone = "http://127.0.0.1:9";
        yield* a.sql`UPDATE peer_environment_links SET urls_json = ${JSON.stringify([gone])}`;
        const code = yield* feedsCode;
        const failed = yield* a.links
          .link({
            url: b.url,
            pairingCode: code.credential,
            access: "post-to-feeds",
            expectedEnvironmentId: box.environmentId,
          })
          .pipe(Effect.flip);
        expect(failed.message).toContain(`did not answer at ${gone}`);
        expect(failed.message).toContain("nothing changed");
        expect(yield* accepts(fullToken)).toBe(true);
        expect(yield* linkToken(a, box.environmentId)).toBe(fullToken);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );
});

it.effect("a link whose row cannot be stored keeps none of its token", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const held = yield* Ref.make<ReadonlySet<string>>(new Set());
      const noted = Layer.effect(
        ServerSecretStore.ServerSecretStore,
        Effect.map(ServerSecretStore.make, (store) =>
          ServerSecretStore.ServerSecretStore.of({
            ...store,
            set: (name, value) =>
              store
                .set(name, value)
                .pipe(Effect.andThen(Ref.update(held, (names) => new Set([...names, name])))),
            remove: (name) =>
              store
                .remove(name)
                .pipe(
                  Effect.andThen(
                    Ref.update(held, (names) => new Set([...names].filter((at) => at !== name))),
                  ),
                ),
          }),
        ),
      );
      const a = yield* makeA(laptop, noted);
      yield* a.sql`
        CREATE TRIGGER refuse_link BEFORE INSERT ON peer_environment_links
        BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END
      `;
      const pairing = yield* b.auth.issuePairingCredential();
      const failed = yield* a.links
        .link({ url: b.url, pairingCode: pairing.credential, access: "auto" })
        .pipe(Effect.flip);
      expect(failed.reason).toBe("storage");
      expect(yield* Ref.get(held)).toEqual(new Set());
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("two links racing to one peer leave the stored access matching the token", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);
      const [first, second] = yield* Effect.all(
        [b.auth.issuePairingCredential(), b.auth.issuePairingCredential()],
        { concurrency: 2 },
      );
      yield* Effect.all(
        [
          a.links.link({ url: b.url, pairingCode: first.credential, access: "read-only" }),
          a.links.link({ url: b.url, pairingCode: second.credential, access: "full-access" }),
        ],
        { concurrency: 2 },
      );
      const [stored] = yield* a.links.list;
      // The token sent is the one issued with the access the row records.
      const { modes } = yield* probe(a);
      expect(modes).toBe(
        stored!.access === "read-only" ? "approval-required/default" : "full-access/default",
      );
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** A bare HTTP server on a socket of its own, answering with `handle`. */
const serveRaw = <E, R>(
  handle: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Layer.build(Layer.fresh(NodeHttpServer.layerTest)).pipe(
    Effect.flatMap((server) =>
      Effect.gen(function* () {
        yield* HttpServer.serve(Effect.flatMap(HttpServerRequest.HttpServerRequest, handle)).pipe(
          Layer.build,
        );
        const address = (yield* HttpServer.HttpServer).address;
        if (address._tag === "UnixPathAddress") return yield* Effect.die("expected a TCP address");
        return `http://127.0.0.1:${address.port}`;
      }).pipe(Effect.provideContext(server)),
    ),
  );

it.effect("never follows a peer's redirect with the pairing code", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const received = yield* Ref.make<ReadonlyArray<string>>([]);
      const elsewhere = yield* serveRaw((request) =>
        Ref.update(received, (seen) => [...seen, `${request.method} ${request.url}`]).pipe(
          Effect.as(HttpServerResponse.empty({ status: 404 })),
        ),
      );
      // Answers as B, then sends every linking request on to another address.
      const front = yield* serveRaw((request) =>
        request.url.startsWith("/.well-known/weave/environment")
          ? HttpClient.get(`${b.url}${request.url}`).pipe(
              Effect.flatMap((response) => response.text),
              Effect.map((body) =>
                HttpServerResponse.text(body, { contentType: "application/json" }),
              ),
              Effect.provide(FetchHttpClient.layer),
              Effect.orDie,
            )
          : Effect.succeed(
              HttpServerResponse.empty({
                status: 307,
                headers: { location: `${elsewhere}${request.url}` },
              }),
            ),
      );
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links
        .link({ url: front, pairingCode: pairing.credential, access: "auto" })
        .pipe(Effect.flip);
      expect(yield* Ref.get(received)).toEqual([]);
      expect(yield* a.links.list).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("never sends a link's token to an address that stops answering as that peer", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(boxAlone);
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });
      yield* probe(a, undefined, undefined, boxAlone);
      expect((yield* Ref.get(b.bearers)).length).toBeGreaterThan(0);

      // The address now answers as another environment, as a reused LAN address would.
      yield* Ref.set(b.descriptor, descriptorOf("environment-impostor", "Impostor"));
      yield* Ref.set(b.bearers, []);
      const failed = yield* probe(a, undefined, undefined, boxAlone).pipe(Effect.flip);
      expect(failed.message).toContain("Box did not answer");
      expect(yield* Ref.get(b.bearers)).toEqual([]);
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["unreachable"]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** Records the link's address as the port just below `peer`'s, where it ran before it restarted. */
const movedFrom = (a: Effect.Success<ReturnType<typeof makeA>>, peer: ServedPeer) => {
  const before = new URL(peer.url);
  before.port = String(Number(before.port) - 1);
  return a.sql`
    UPDATE peer_environment_links SET urls_json = ${JSON.stringify([before.origin])}
  `.pipe(Effect.as(before.origin));
};

// Its own id, so another test's peer on a nearby port never answers as it.
const moved = descriptorOf("environment-moved-box", "Moved box");
const probeMoved = (a: Effect.Success<ReturnType<typeof makeA>>) =>
  a.peer.call({
    environmentId: moved.environmentId,
    tool: "probe",
    arguments: {},
    limits: { runtimeMode: "full-access", interactionMode: "default" },
    success: Probe,
  });

it.live("follows a peer that restarted on a nearby port and keeps its new address", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(moved);
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });

      yield* movedFrom(a, b);
      expect(yield* probeMoved(a)).toMatchObject({
        caller: `Linked environment · ${laptop.label}`,
      });
      expect(Option.getOrThrow(yield* a.links.get(moved.environmentId)).urls).toEqual([b.url]);

      yield* movedFrom(a, b);
      expect((yield* a.links.list).map((link) => [link.status, link.urls])).toEqual([
        ["reachable", [b.url]],
      ]);
      expect(Option.getOrThrow(yield* a.links.get(moved.environmentId)).urls).toEqual([b.url]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("never sends a link's token to a nearby port that answers as another environment", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(moved);
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });

      const before = yield* movedFrom(a, b);
      yield* Ref.set(b.descriptor, descriptorOf("environment-impostor", "Impostor"));
      yield* Ref.set(b.bearers, []);
      const failed = yield* probeMoved(a).pipe(Effect.flip);
      expect(failed.message).toContain(`Moved box did not answer at ${before} or a port near it.`);
      expect(yield* Ref.get(b.bearers)).toEqual([]);
      expect(Option.getOrThrow(yield* a.links.get(moved.environmentId)).urls).toEqual([before]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("lists a peer asleep at every address as unreachable once its probe budget ends", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      // Another address of the same machine, asleep too.
      const wake = yield* Deferred.make<void>();
      const elsewhere = yield* serveRaw(() =>
        Deferred.await(wake).pipe(Effect.as(HttpServerResponse.empty({ status: 503 }))),
      );
      yield* Effect.addFinalizer(() => Deferred.succeed(wake, undefined));
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({
        url: b.url,
        alternateUrls: [elsewhere],
        pairingCode: pairing.credential,
        access: "auto",
      });

      yield* Ref.set(b.asleep, true);
      const listing = yield* a.links.list.pipe(Effect.forkScoped);
      yield* Queue.take(b.unanswered);
      yield* TestClock.adjust(Duration.seconds(3));
      const listed = yield* Fiber.join(listing);
      expect(listed.map((link) => link.status)).toEqual(["unreachable"]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("lists a peer as reachable at another address while its first one sleeps", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const described = yield* HttpClient.get(`${b.url}/.well-known/weave/environment`).pipe(
        Effect.flatMap((response) => response.text),
        Effect.provide(FetchHttpClient.layer),
      );
      // Another address of the same machine that answers.
      const elsewhere = yield* serveRaw(() =>
        Effect.succeed(HttpServerResponse.text(described, { contentType: "application/json" })),
      );
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({
        url: b.url,
        alternateUrls: [elsewhere],
        pairingCode: pairing.credential,
        access: "auto",
      });

      yield* Ref.set(b.asleep, true);
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["reachable"]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("resolves a link at its answering address without waiting out a sleeping first", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const described = yield* HttpClient.get(`${b.url}/.well-known/weave/environment`).pipe(
        Effect.flatMap((response) => response.text),
        Effect.provide(FetchHttpClient.layer),
      );
      const elsewhere = yield* serveRaw(() =>
        Effect.succeed(HttpServerResponse.text(described, { contentType: "application/json" })),
      );
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({
        url: b.url,
        alternateUrls: [elsewhere],
        pairingCode: pairing.credential,
        access: "auto",
      });

      yield* Ref.set(b.asleep, true);
      // The clock never moves: a resolve that waited out the sleeping address would never return.
      const first = yield* a.links.resolve(box.environmentId).pipe(Effect.forkScoped);
      yield* Queue.take(b.unanswered);
      expect((yield* Fiber.join(first)).url).toBe(elsewhere);
      expect((yield* a.links.resolve(box.environmentId)).url).toBe(elsewhere);
      // Nothing that belongs to another profile than the first reaches a linked computer.
      const refused = yield* a.links
        .resolve(box.environmentId)
        .pipe(
          Effect.provideService(ActsFor, { homeProfileId: ProfileId.make("personal") }),
          Effect.flip,
        );
      expect(refused.reason).toBe("incompatible");
      expect(refused.message).toContain("can't be reached from this profile");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("cancelling a descriptor probe aborts its request and leaves later resolves fresh", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const hold = yield* Ref.make(false);
      const requests = yield* Ref.make(0);
      const entered = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<void>();
      const holdDescriptor = HttpRouter.middleware(
        (httpEffect) =>
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            if (request.url.startsWith("/.well-known/weave/environment")) {
              yield* Ref.update(requests, (count) => count + 1);
              if (yield* Ref.get(hold)) {
                return yield* Deferred.succeed(entered, undefined).pipe(
                  Effect.andThen(Effect.never),
                  Effect.onInterrupt(() =>
                    Deferred.succeed(interrupted, undefined).pipe(Effect.asVoid),
                  ),
                  Effect.interruptible,
                );
              }
            }
            return yield* httpEffect;
          }),
        { global: true },
      );
      const b = yield* servePeer(
        box,
        Layer.merge(McpHttpServer.toolkitRegistration(ProbeToolkit, probeHandlers), holdDescriptor),
      );
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });
      yield* Ref.set(b.bearers, []);
      yield* Ref.set(requests, 0);
      yield* Ref.set(hold, true);

      const resolving = yield* a.links.resolve(box.environmentId).pipe(Effect.forkScoped);
      yield* Deferred.await(entered);
      yield* Fiber.interrupt(resolving);
      yield* Deferred.await(interrupted);

      yield* Ref.set(hold, false);
      expect((yield* a.links.resolve(box.environmentId)).url).toBe(b.url);
      expect(yield* Ref.get(requests)).toBe(2);
      expect(yield* Ref.get(b.bearers)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("one dropped descriptor request does not list a live peer as unreachable", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const dropNext = yield* Ref.make(false);
      const dropOnce = HttpRouter.middleware(
        (httpEffect) =>
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            if (
              request.url.startsWith("/.well-known/weave/environment") &&
              (yield* Ref.getAndSet(dropNext, false))
            ) {
              return HttpServerResponse.empty({ status: 503 });
            }
            return yield* httpEffect;
          }),
        { global: true },
      );
      const b = yield* servePeer(
        box,
        Layer.merge(McpHttpServer.toolkitRegistration(ProbeToolkit, probeHandlers), dropOnce),
      );
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });

      yield* Ref.set(dropNext, true);
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["reachable"]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("reads one stored link without asking the peer", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });
      yield* Ref.set(b.probes, 0);

      const stored = yield* a.links.get(box.environmentId);
      expect(Option.map(stored, (link) => link.label)).toEqual(Option.some("Box"));
      expect(Option.isNone(yield* a.links.get(laptop.environmentId))).toBe(true);
      expect(yield* Ref.get(b.probes)).toBe(0);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a linked peer that is renamed shows its new name", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });

      yield* Ref.set(b.descriptor, descriptorOf(box.environmentId, "Box Mini"));
      expect((yield* a.links.resolve(box.environmentId)).link.label).toBe("Box Mini");
      const stored = yield* a.links.get(box.environmentId);
      expect(Option.map(stored, (link) => link.label)).toEqual(Option.some("Box Mini"));

      yield* Ref.set(b.descriptor, descriptorOf(box.environmentId, "Box Studio"));
      expect((yield* a.links.list).map((link) => link.label)).toEqual(["Box Studio"]);
      const storedAfterList = yield* a.links.get(box.environmentId);
      expect(Option.map(storedAfterList, (link) => link.label)).toEqual(Option.some("Box Studio"));
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "a link forgotten while it resolves says it is not linked, not that it lost its credential",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveB(box);
        const beforeGet = yield* Ref.make<Effect.Effect<void>>(Effect.void);
        const racing = Layer.effect(
          ServerSecretStore.ServerSecretStore,
          Effect.map(ServerSecretStore.make, (store) =>
            ServerSecretStore.ServerSecretStore.of({
              ...store,
              get: (name) =>
                Ref.getAndSet(beforeGet, Effect.void).pipe(
                  Effect.flatten,
                  Effect.andThen(store.get(name)),
                ),
            }),
          ),
        );
        const a = yield* makeA(laptop, racing);
        const pairing = yield* b.auth.issuePairingCredential();
        yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });

        yield* Ref.set(beforeGet, Effect.orDie(Effect.asVoid(a.links.unlink(box.environmentId))));
        const forgotten = yield* probe(a).pipe(Effect.flip);
        expect(forgotten.message).toContain("not linked to");
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("ignores outcomes using the credential replaced by relinking", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const hold = yield* Ref.make(false);
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const holdMcp = HttpRouter.middleware(
        (httpEffect) =>
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            if (request.url === "/mcp" && (yield* Ref.getAndSet(hold, false))) {
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(release);
              return HttpServerResponse.empty({ status: 401 });
            }
            return yield* httpEffect;
          }),
        { global: true },
      );
      const b = yield* servePeer(
        box,
        Layer.merge(McpHttpServer.toolkitRegistration(ProbeToolkit, probeHandlers), holdMcp),
      );
      const a = yield* makeA(laptop);
      yield* a.links.link({
        url: b.url,
        pairingCode: (yield* b.auth.issuePairingCredential()).credential,
        access: "auto",
      });
      const oldCredential = yield* a.links.resolve(box.environmentId);
      yield* Ref.set(hold, true);
      const stale = yield* probe(a).pipe(Effect.flip, Effect.forkScoped);
      yield* Deferred.await(entered);
      yield* a.links.link({
        url: b.url,
        pairingCode: (yield* b.auth.issuePairingCredential()).credential,
        access: "auto",
      });
      yield* probe(a);
      yield* Deferred.succeed(release, undefined);
      expect((yield* Fiber.join(stale)).code).toBe("capability_denied");
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["reachable"]);
      expect(Option.getOrThrow(yield* a.links.get(box.environmentId)).lastError).toBeNull();
      yield* a.links.recordOutcome(yield* a.links.resolve(box.environmentId), {
        error: PeerLinks.LINK_CREDENTIAL_REFUSED,
      });
      const relinkedExpiry = Option.getOrThrow(yield* a.links.get(box.environmentId)).expiresAt;
      yield* TestClock.adjust(Duration.days(2));
      yield* a.links.recordOutcome(oldCredential, { error: null });
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["unauthorized"]);
      expect(Option.getOrThrow(yield* a.links.get(box.environmentId)).expiresAt).toEqual(
        relinkedExpiry,
      );
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a link in use outlives its first lifetime on both sides until the peer refuses it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);
      yield* a.links.link({
        url: b.url,
        pairingCode: (yield* b.auth.issuePairingCredential()).credential,
        access: "auto",
      });
      const storedExpiry = a.links
        .get(box.environmentId)
        .pipe(Effect.map((link) => Option.getOrThrow(link).expiresAt.epochMilliseconds));
      const linkedExpiry = yield* storedExpiry;

      yield* TestClock.adjust(Duration.days(2));
      yield* probe(a);
      expect(yield* storedExpiry).toBe(linkedExpiry + Duration.toMillis("2 days"));
      // A call within a day of the last extension writes nothing.
      yield* TestClock.adjust(Duration.hours(12));
      yield* probe(a);
      expect(yield* storedExpiry).toBe(linkedExpiry + Duration.toMillis("2 days"));

      // Past the first lifetime, both the link and the peer's session still hold.
      yield* TestClock.adjust(Duration.days(29));
      yield* probe(a);
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["reachable"]);
      const extendedExpiry = yield* storedExpiry;
      expect(extendedExpiry).toBe(linkedExpiry + Duration.toMillis(Duration.hours(31 * 24 + 12)));

      const [session] = yield* linkedSessions(b);
      yield* b.auth.revokeSession(session!.sessionId);
      yield* TestClock.adjust(Duration.days(2));
      expect((yield* probe(a).pipe(Effect.flip)).code).toBe("capability_denied");
      expect(yield* storedExpiry).toBe(extendedExpiry);
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["unauthorized"]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** A peer that answers its token endpoint as if it granted `expiresIn` seconds. */
const grantingLifetime = (expiresIn: number) =>
  HttpRouter.middleware(
    (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const response = yield* httpEffect;
        if (request.url !== "/oauth/mcp/token" || response.body._tag !== "Uint8Array") {
          return response;
        }
        const granted: object = JSON.parse(new TextDecoder().decode(response.body.body));
        return HttpServerResponse.jsonUnsafe({ ...granted, expires_in: expiresIn });
      }),
    { global: true },
  );

it.effect.each([
  { expiresIn: 400 * 24 * 60 * 60, stored: Duration.toSeconds(Duration.days(30)) },
  { expiresIn: 3600.9, stored: 3600 },
  { expiresIn: 0, stored: null },
  { expiresIn: -60, stored: null },
])("stores a granted lifetime of $expiresIn seconds as $stored", ({ expiresIn, stored }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* servePeer(
        box,
        Layer.merge(
          McpHttpServer.toolkitRegistration(ProbeToolkit, probeHandlers),
          grantingLifetime(expiresIn),
        ),
      );
      const a = yield* makeA(laptop);
      yield* a.links.link({
        url: b.url,
        pairingCode: (yield* b.auth.issuePairingCredential()).credential,
        access: "auto",
      });
      const rows = yield* a.sql<{
        readonly lifetime_seconds: number | null;
      }>`SELECT lifetime_seconds FROM peer_environment_links`;
      expect(rows).toEqual([{ lifetime_seconds: stored }]);
      for (const link of yield* a.links.list) {
        const shown = Duration.toSeconds(DateTime.distance(link.linkedAt, link.expiresAt));
        expect(shown).toBeLessThanOrEqual(Duration.toSeconds(Duration.days(30)));
      }
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("extends a link by accepted calls only once its expiry would move by over a day", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);
      yield* a.links.link({
        url: b.url,
        pairingCode: (yield* b.auth.issuePairingCredential()).credential,
        access: "auto",
      });
      const resolved = yield* a.links.resolve(box.environmentId);
      const storedExpiry = a.links
        .get(box.environmentId)
        .pipe(Effect.map((link) => Option.getOrThrow(link).expiresAt.epochMilliseconds));
      const linkedExpiry = yield* storedExpiry;

      yield* TestClock.adjust(Duration.days(1));
      yield* a.links.recordOutcome(resolved, { error: null });
      expect(yield* storedExpiry).toBe(linkedExpiry);
      yield* TestClock.adjust(Duration.millis(1));
      yield* a.links.recordOutcome(resolved, { error: null });
      expect(yield* storedExpiry).toBe(linkedExpiry + Duration.toMillis("1 day") + 1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("extends a link whose accepted call is recorded after the link's expiry", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);
      yield* a.links.link({
        url: b.url,
        pairingCode: (yield* b.auth.issuePairingCredential()).credential,
        access: "auto",
      });
      const accepted = yield* a.links.resolve(box.environmentId);

      yield* TestClock.adjust(Duration.sum(Duration.days(30), Duration.minutes(1)));
      yield* a.links.recordOutcome(accepted, { error: null });
      const now = yield* DateTime.now;
      expect(Option.getOrThrow(yield* a.links.get(box.environmentId)).expiresAt).toEqual(
        DateTime.add(now, { days: 30 }),
      );
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["reachable"]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a link stored without a granted lifetime keeps its expiry however it is used", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);
      yield* a.links.link({
        url: b.url,
        pairingCode: (yield* b.auth.issuePairingCredential()).credential,
        access: "auto",
      });
      yield* a.sql`UPDATE peer_environment_links SET lifetime_seconds = NULL`;
      const linkedExpiry = Option.getOrThrow(yield* a.links.get(box.environmentId)).expiresAt;

      yield* TestClock.adjust(Duration.days(2));
      yield* probe(a);
      expect(Option.getOrThrow(yield* a.links.get(box.environmentId)).expiresAt).toEqual(
        linkedExpiry,
      );
      yield* TestClock.adjust(Duration.days(28));
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["expired"]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("tells the agent to link again once the peer revokes the link or it expires", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(boxAlone);
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });
      yield* probe(a, undefined, undefined, boxAlone);

      const [session] = yield* linkedSessions(b);
      yield* b.auth.revokeSession(session!.sessionId);
      const revoked = yield* probe(a, undefined, undefined, boxAlone).pipe(Effect.flip);
      expect(revoked.code).toBe("capability_denied");
      expect(revoked.message).toContain("revoked there");
      // B still answers, but it refuses the link's credential.
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["unauthorized"]);

      yield* Ref.set(b.descriptor, laptop);
      expect((yield* probe(a, undefined, undefined, boxAlone).pipe(Effect.flip)).code).toBe(
        "orchestration_error",
      );
      yield* Ref.set(b.descriptor, boxAlone);
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["unauthorized"]);
      yield* a.links.recordOutcome(yield* a.links.resolve(boxAlone.environmentId), {
        error: "A later transport failure.",
      });
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["unauthorized"]);

      yield* a.links.link({
        url: b.url,
        pairingCode: (yield* b.auth.issuePairingCredential()).credential,
        access: "auto",
      });
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["reachable"]);
      // A link made with a peer that later answers without the fence, as
      // one made before the fence or a peer moved back to such a version.
      yield* Ref.set(
        b.descriptor,
        descriptorOf(boxAlone.environmentId, "Box", { linkFence: false }),
      );
      yield* Ref.set(b.bearers, []);
      const unfenced = yield* probe(a, undefined, undefined, boxAlone).pipe(Effect.flip);
      expect(unfenced.code).toBe("capability_denied");
      expect(unfenced.message).toContain("cannot keep a linked agent's limits");
      expect(yield* Ref.get(b.bearers)).toEqual([]);
      yield* Ref.set(b.descriptor, boxAlone);

      // A link stored before links were marked: its session there is not a
      // link's, so the peer would not fence its work even though it can.
      yield* a.sql`UPDATE peer_environment_links SET fenced = 0`;
      // Linking again is its only way back, as for an expired link.
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["expired"]);
      const legacy = yield* probe(a, undefined, undefined, boxAlone).pipe(Effect.flip);
      expect(legacy.code).toBe("capability_denied");
      expect(legacy.message).toContain("Link it again");
      expect(yield* Ref.get(b.bearers)).toEqual([]);
      yield* a.links.link({
        url: b.url,
        pairingCode: (yield* b.auth.issuePairingCredential()).credential,
        access: "auto",
      });
      yield* probe(a, undefined, undefined, boxAlone);

      yield* TestClock.adjust(Duration.days(31));
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["expired"]);
      yield* Ref.set(b.bearers, []);
      const expired = yield* probe(a, undefined, undefined, boxAlone).pipe(Effect.flip);
      expect(expired.code).toBe("capability_denied");
      expect(expired.message).toContain("expired");
      expect(yield* Ref.get(b.bearers)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "refuses to link itself, plain http off this machine and the tailnet, or a peer that cannot hold a linked agent to its limits",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveB(
          descriptorOf("environment-box", "Box", { mcpModeLimitHeader: false }),
        );
        const a = yield* makeA(laptop);
        const pairing = yield* b.auth.issuePairingCredential();
        const older = yield* a.links
          .link({ url: b.url, pairingCode: pairing.credential, access: "auto" })
          .pipe(Effect.flip);
        expect(older.reason).toBe("incompatible");
        // Nor one whose link's work could reach the user's own threads there.
        yield* Ref.set(
          b.descriptor,
          descriptorOf(boxAlone.environmentId, "Box", { linkFence: false }),
        );
        const unfenced = yield* a.links
          .link({ url: b.url, pairingCode: pairing.credential, access: "auto" })
          .pipe(Effect.flip);
        expect(unfenced.reason).toBe("incompatible");

        // Plain http to a LAN address would carry the code and token in clear.
        const lan = yield* a.links
          .link({
            url: "http://192.168.1.20:3773",
            pairingCode: pairing.credential,
            access: "auto",
          })
          .pipe(Effect.flip);
        expect(lan.message).toContain("plain http");
        const lanAlternate = yield* a.links
          .link({
            url: b.url,
            alternateUrls: ["http://192.168.1.20:3773"],
            pairingCode: pairing.credential,
            access: "auto",
          })
          .pipe(Effect.flip);
        expect(lanAlternate.message).toContain("plain http");

        yield* Ref.set(b.descriptor, laptop);
        const self = yield* a.links
          .link({ url: b.url, pairingCode: pairing.credential, access: "auto" })
          .pipe(Effect.flip);
        expect(self.reason).toBe("self");
        // Neither attempt spent the pairing code on a session.
        expect(yield* linkedSessions(b)).toEqual([]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "plain http to 100.64.0.0/10 links only where this machine's Tailscale knows the node",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const node = (tailnetAddresses: ReadonlyArray<string>) => ({
          name: null,
          magicDnsName: null,
          tailnetIpv4Address: tailnetAddresses[0] ?? null,
          tailnetAddresses,
          online: true,
          login: null,
          tagged: false,
          shared: false,
        });
        const peersRead = yield* Ref.make(0);
        const running = yield* Ref.make(true);
        const unreadable = yield* Ref.make(false);
        const tailscale = TailscaleClient.TailscaleClient.of({
          whois: () => Effect.succeed(null),
          // `tailscale down` still lists the last netmap's nodes.
          peers: Ref.update(peersRead, (count) => count + 1).pipe(
            Effect.andThen(Ref.get(unreadable)),
            Effect.flatMap((stalled) =>
              stalled
                ? Effect.fail(new TailscaleClient.TailscaleUnavailableError({ cause: "stalled" }))
                : Ref.get(running),
            ),
            Effect.map((up) => ({
              running: up,
              self: node(["100.67.211.34", "fd7a:115c:a1e0::1"]),
              peers: [node(["100.101.102.103"])],
            })),
          ),
        });
        const b = yield* serveB(box);
        const pairing = yield* b.auth.issuePairingCredential();
        const linkVia = (
          links: PeerLinks.PeerLinks["Service"],
          alternateUrls: ReadonlyArray<string>,
        ) =>
          links.link({
            url: b.url,
            alternateUrls,
            pairingCode: pairing.credential,
            access: "auto",
          });

        // Every start of this environment shares one state folder, as a restarted server does.
        const state = yield* ServerConfig.layerTest(process.cwd(), {
          prefix: "weave-peer-link-tailnet-",
        }).pipe(Layer.build, Effect.provide(NodeServices.layer));
        const sharedState = Layer.succeed(
          ServerConfig.ServerConfig,
          Context.get(state, ServerConfig.ServerConfig),
        );
        const start = layerLinkingEnvironment(
          laptop,
          undefined,
          undefined,
          tailscale,
          sharedState,
        ).pipe(Layer.build);
        const knownContext = yield* start;
        const known = Context.get(knownContext, PeerLinks.PeerLinks);
        // Another VPN's node in the same range is not encrypted by Tailscale.
        const otherVpn = yield* linkVia(known, ["http://100.64.0.9:3773"]).pipe(Effect.flip);
        expect(otherVpn.message).toContain("plain http");
        expect(
          yield* linkVia(known, ["http://100.67.211.34:3774", "http://100.101.102.103:3773"]),
        ).toMatchObject({
          urls: [new URL(b.url).origin, "http://100.67.211.34:3774", "http://100.101.102.103:3773"],
        });
        // Both links read Tailscale once between them.
        expect(yield* Ref.get(peersRead)).toBe(1);

        // A server that starts while Tailscale cannot be read (WSL interop stalls under load)
        // uses the listing saved by the last successful read.
        const relink = (links: PeerLinks.PeerLinks["Service"]) =>
          b.auth.issuePairingCredential().pipe(
            Effect.flatMap(({ credential }) =>
              links.link({
                url: b.url,
                alternateUrls: ["http://100.101.102.103:3773"],
                pairingCode: credential,
                access: "auto",
              }),
            ),
          );
        const restarted = () =>
          start.pipe(Effect.map((context) => Context.get(context, PeerLinks.PeerLinks)));
        yield* Ref.set(unreadable, true);
        yield* TestClock.adjust("1 minute");
        expect(yield* relink(yield* restarted())).toMatchObject({
          urls: [new URL(b.url).origin, "http://100.101.102.103:3773"],
        });
        yield* Ref.set(unreadable, false);

        // Once Tailscale is down, another network may route that address:
        // a call never sends the token there.
        const sql = Context.get(knownContext, SqlClient.SqlClient);
        yield* sql`UPDATE peer_environment_links SET urls_json = '["http://100.101.102.103:3773"]'`;
        yield* Ref.set(running, false);
        yield* TestClock.adjust("1 minute");
        const dropped = yield* known.resolve(box.environmentId).pipe(Effect.flip);
        expect(dropped.message).toContain("Tailscale no longer lists");
        expect(yield* Ref.get(peersRead)).toBe(3);
        // Linking again never sends the earlier token there either, to end that link.
        const relinkThere = yield* known
          .link({
            url: b.url,
            pairingCode: (yield* b.auth.issuePairingCredential()).credential,
            access: "post-to-feeds",
            expectedEnvironmentId: box.environmentId,
          })
          .pipe(Effect.flip);
        expect(relinkThere.message).toContain("Tailscale no longer lists");
        expect(relinkThere.message).toContain("nothing changed");
        // A stopped Tailscale replaces the saved listing, so a later failed read confirms none.
        yield* Ref.set(unreadable, true);
        const afterStop = yield* relink(yield* restarted()).pipe(Effect.flip);
        expect(afterStop.message).toContain("plain http");

        // Without Tailscale here, no 100.x address is known to be on a tailnet.
        const absent = yield* makeA(laptop);
        const unconfirmed = yield* linkVia(absent.links, ["http://100.101.102.103:3773"]).pipe(
          Effect.flip,
        );
        expect(unconfirmed.message).toContain("plain http");
        expect((yield* linkedSessions(b)).length).toBe(1);

        // A saved listing stands in for up to 30 days, and confirms nothing after that.
        yield* Ref.set(running, true);
        yield* Ref.set(unreadable, false);
        yield* relink(yield* restarted());
        yield* Ref.set(unreadable, true);
        yield* TestClock.adjust("29 days");
        yield* relink(yield* restarted());
        yield* TestClock.adjust("2 days");
        const expired = yield* relink(yield* restarted()).pipe(Effect.flip);
        expect(expired.message).toContain("plain http");
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "linking a picked machine skips an address that answers as another, and never signs in there",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        // Both answer on this machine's loopback, as a desktop app's own backends do.
        const impostor = yield* serveApart(descriptorOf("environment-impostor", "Impostor"));
        const b = yield* serveB(box);
        const a = yield* makeA(laptop);
        const pairing = yield* b.auth.issuePairingCredential();
        const linked = yield* a.links.link({
          url: impostor.url,
          alternateUrls: [b.url],
          pairingCode: pairing.credential,
          access: "auto",
          expectedEnvironmentId: box.environmentId,
        });
        expect(linked).toMatchObject({ environmentId: box.environmentId, urls: [b.url] });
        yield* probe(a);
        expect(yield* linkedSessions(impostor)).toEqual([]);
        expect(yield* Ref.get(impostor.bearers)).toEqual([]);
        expect((yield* linkedSessions(b)).length).toBe(1);

        // An address alone that answers as the linked box never takes over its link.
        yield* Ref.set(impostor.descriptor, box);
        const second = yield* impostor.auth.issuePairingCredential();
        const taken = yield* a.links
          .link({ url: impostor.url, pairingCode: second.credential, access: "auto" })
          .pipe(Effect.flip);
        expect(taken.message).toContain("already linked");
        expect(yield* linkedSessions(impostor)).toEqual([]);
        expect(Option.getOrUndefined(yield* a.links.get(box.environmentId))?.urls).toEqual([b.url]);
        // The address the link already has still renews it.
        const renewal = yield* b.auth.issuePairingCredential();
        expect(
          yield* a.links.link({ url: b.url, pairingCode: renewal.credential, access: "auto" }),
        ).toMatchObject({ urls: [b.url] });
        // A picked machine also links at a loopback spelling of its own.
        const atLocalhost = b.url.replace("127.0.0.1", "localhost");
        const relinked = yield* b.auth.issuePairingCredential();
        expect(
          yield* a.links.link({
            url: atLocalhost,
            pairingCode: relinked.credential,
            access: "auto",
            expectedEnvironmentId: box.environmentId,
          }),
        ).toMatchObject({ urls: [atLocalhost] });
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("linking a picked machine that answers nowhere names it and links nothing", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const impostor = yield* serveApart(descriptorOf("environment-impostor", "Impostor"));
      const a = yield* makeA(laptop);
      const failed = yield* a.links
        .link({
          url: impostor.url,
          alternateUrls: ["http://192.168.1.20:3773"],
          pairingCode: "unused",
          access: "auto",
          expectedEnvironmentId: box.environmentId,
          expectedLabel: "Box",
        })
        .pipe(Effect.flip);
      expect(failed.reason).toBe("unreachable");
      expect(failed.message).toBe(
        `This environment could not reach Box: ${new URL(impostor.url).origin} answered as another environment, Impostor. http://192.168.1.20:3773 is plain http, which would send the link's credentials unencrypted. Plain http is used only on this machine, to a Tailscale name or IPv6 address, or to a 100.x address this machine's Tailscale lists; otherwise use https.`,
      );
      expect(yield* a.links.list).toEqual([]);
      expect(yield* linkedSessions(impostor)).toEqual([]);

      // Every address refused: the message says why.
      const refused = yield* a.links
        .link({
          url: "http://192.168.1.20:3773",
          pairingCode: "unused",
          access: "auto",
          expectedEnvironmentId: box.environmentId,
          expectedLabel: "Box",
        })
        .pipe(Effect.flip);
      expect(refused.message).toContain("could not reach Box");
      expect(refused.message).toContain("plain http");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("linking an address with nothing listening says so, unlike one that is not Weavewing", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const closed = yield* Effect.scoped(
        serveRaw(() => Effect.succeed(HttpServerResponse.empty({ status: 404 }))),
      );
      const notWeave = yield* serveRaw(() =>
        Effect.succeed(
          HttpServerResponse.text("<h1>Not Found</h1>", { status: 404, contentType: "text/html" }),
        ),
      );
      const a = yield* makeA(laptop);
      const linking = (url: string) =>
        a.links.link({ url, pairingCode: "unused", access: "auto" }).pipe(Effect.flip);
      expect((yield* linking(closed)).message).toBe(`${closed} did not answer (ECONNREFUSED).`);
      expect((yield* linking(notWeave)).message).toBe(
        `${notWeave} answered, but not as a Weavewing environment this version understands.`,
      );
      expect(yield* a.links.list).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** An https listener whose certificate this machine does not trust. */
const serveUntrusted = Layer.build(
  Layer.fresh(
    NodeHttpServer.layerServer(
      () =>
        NodeHttps.createServer({
          key: NodeFS.readFileSync(new URL("./fixtures/localhost-key.pem", import.meta.url)),
          cert: NodeFS.readFileSync(new URL("./fixtures/localhost-cert.pem", import.meta.url)),
        }),
      { port: 0, host: "127.0.0.1" },
    ),
  ),
).pipe(
  Effect.map((server) => {
    const address = Context.get(server, HttpServer.HttpServer).address;
    if (address._tag === "UnixPathAddress") throw new Error("expected a TCP address");
    return `https://127.0.0.1:${address.port}`;
  }),
);

it.effect("names an untrusted certificate instead of calling the peer something else", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const untrusted = yield* serveUntrusted;
      const a = yield* makeA(laptop);
      const failed = yield* a.links
        .link({ url: untrusted, pairingCode: "unused", access: "auto" })
        .pipe(Effect.flip);
      expect(failed.reason).toBe("unreachable");
      expect(failed.message).toContain("certificate this machine rejected");
      expect(failed.message).toContain("DEPTH_ZERO_SELF_SIGNED_CERT");
      expect(yield* a.links.list).toEqual([]);

      // A stored link tries its next address past an untrusted one.
      const b = yield* serveB(box);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });
      yield* a.sql`
        UPDATE peer_environment_links
        SET urls_json = ${JSON.stringify([untrusted, b.url])}
        WHERE environment_id = ${box.environmentId}
      `;
      expect((yield* a.links.resolve(box.environmentId)).url).toBe(b.url);
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["reachable"]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it("reads Node's TLS verification code from anywhere in a cause chain", () => {
  for (const code of [
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "CERT_HAS_EXPIRED",
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "HOSTNAME_MISMATCH",
    "INVALID_CA",
    "INVALID_PURPOSE",
    "PATH_LENGTH_EXCEEDED",
  ]) {
    expect(PeerLinks.certificateErrorCode({ code })).toBe(code);
  }
  const wrapped = { message: "fetch failed", cause: { cause: { code: "INVALID_CA" } } };
  expect(PeerLinks.certificateErrorCode(wrapped)).toBe("INVALID_CA");
  expect(PeerLinks.certificateErrorCode({ cause: { code: "ECONNREFUSED" } })).toBeUndefined();
  expect(PeerLinks.certificateErrorCode(new Error("timed out"))).toBeUndefined();
});
