import { assert, describe, it } from "@effect/vitest";
import {
  BOOKMARK_REMINDER_NOTIFICATIONS_CAPABILITY,
  EnvironmentAuthInvalidReason,
  EXPIRED_CREDENTIAL_REASON_CAPABILITY,
  REVOKED_CREDENTIAL_REASON_CAPABILITY,
  SERVER_PROOF_REASONS_CAPABILITY,
  Notification,
  NotificationSource,
  ServerConfigStreamEvent,
  ServerSettings,
  type SavedTileNode,
  type TileLayoutArea,
  WEAVE_WIRE_LITERALS_CAPABILITY,
  WorktreeProvider,
  WS_METHODS,
} from "@weave/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as Stream from "effect/Stream";
import { Rpc, RpcGroup, RpcMessage, RpcSerialization, RpcServer } from "effect/rpc";

import {
  clientAuthInvalidReason,
  legacyResponseMappers,
  readClientWireCapabilities,
  withClientWireCapabilities,
} from "./clientWireCompat.ts";

// What the mobile build from before the Weave rename declares, what clients built after the rename
// but before `weaveWireLiterals` declare, and what current clients declare.
const BUILD_8_CAPABILITIES =
  "settingsSecretReferences,scheduledTaskSkippedStatus,peerLinkUnauthorizedStatus,terminalWorkspaceChangedError,scheduledTaskEventSchedule,assistantTextParts,automations";
const RENAMED_CAPABILITIES = `${BUILD_8_CAPABILITIES},${BOOKMARK_REMINDER_NOTIFICATIONS_CAPABILITY}`;
const WEAVE_LITERALS_CAPABILITIES = `${RENAMED_CAPABILITIES},${WEAVE_WIRE_LITERALS_CAPABILITY}`;
const CURRENT_CAPABILITIES = `${WEAVE_LITERALS_CAPABILITIES},${EXPIRED_CREDENTIAL_REASON_CAPABILITY}`;

const decodeSettings = Schema.decodeSync(ServerSettings);
const encodeSettingsValue = Schema.encodeSync(ServerSettings);
const decodeSettingsEffect = Schema.decodeEffect(ServerSettings);
const decodeNotification = Schema.decodeUnknownSync(Notification);
const encodeNotificationValue = Schema.encodeSync(Notification);

const encodeSettings = (worktreeProvider: string) =>
  encodeSettingsValue(decodeSettings({ worktreeProvider }));

const SOURCE_SAMPLES: Readonly<Record<string, unknown>> = {
  report: { kind: "report", authorKind: "agent", authorId: "author-1" },
  automation: { kind: "automation", scheduledTaskId: "task-1", runId: "run-1" },
  review: { kind: "review", scheduledTaskId: "task-1", runId: "run-1", findingId: "finding-1" },
  agent: { kind: "agent", threadId: "thread-1" },
  bookmark: { kind: "bookmark", bookmarkId: "bookmark-1", messageId: "message-1" },
};

const encodeNotification = (kind: string) =>
  encodeNotificationValue(
    decodeNotification({
      id: "notification-1",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      severity: "info",
      title: "Saved message",
      source: SOURCE_SAMPLES[kind],
      threadId: "thread-1",
      projectId: null,
      readAt: null,
      dismissedAt: null,
      snoozedUntil: null,
      repeatCount: 0,
    }),
  );

const respond = (method: string, value: unknown, declared = BUILD_8_CAPABILITIES) =>
  (
    legacyResponseMappers(readClientWireCapabilities(declared)).get(method) ??
    ((same: unknown) => same)
  )(value);

describe("client wire compatibility", () => {
  it.effect.each([
    { declared: BUILD_8_CAPABILITIES, worktreeProvider: "t3" },
    { declared: RENAMED_CAPABILITIES, worktreeProvider: "t3" },
    { declared: CURRENT_CAPABILITIES, worktreeProvider: "weave" },
  ])(
    "streams settings updates with worktree provider $worktreeProvider to a client that declared $declared",
    ({ declared, worktreeProvider }) =>
      Effect.gen(function* () {
        const group = RpcGroup.make(
          Rpc.make(WS_METHODS.subscribeServerConfig, {
            success: ServerConfigStreamEvent,
            stream: true,
          }),
        );
        const responses = yield* Queue.unbounded<RpcMessage.FromServerEncoded>();
        const receive = yield* Deferred.make<Parameters<RpcServer.Protocol["Service"]["run"]>[0]>();
        const protocol = yield* RpcServer.Protocol.make((write) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(receive, write);
            const serialization = yield* RpcSerialization.RpcSerialization;
            return {
              disconnects: yield* Queue.unbounded<number>(),
              send: (_clientId, response) => Queue.offer(responses, response),
              end: () => Effect.void,
              clientIds: Effect.succeed(new Set([0])),
              initialMessage: Effect.succeedNone,
              supportsAck: false,
              supportsTransferables: false,
              supportsSpanPropagation: false,
              supportsNotifications: true,
              codecFor: serialization.codecFor,
            };
          }),
        );
        const settings = yield* decodeSettingsEffect({});
        yield* RpcServer.make(group).pipe(
          Effect.provide(
            group.toLayerHandler(WS_METHODS.subscribeServerConfig, () =>
              Stream.make({
                version: 1 as const,
                type: "settingsUpdated" as const,
                payload: { settings },
              }),
            ),
          ),
          Effect.provideService(
            RpcServer.Protocol,
            withClientWireCapabilities(protocol, readClientWireCapabilities(declared)),
          ),
          Effect.forkScoped,
        );
        const write = yield* Deferred.await(receive);
        yield* write(0, {
          _tag: "Request",
          id: "1",
          tag: WS_METHODS.subscribeServerConfig,
          payload: null,
          headers: [],
        });

        const chunk = yield* Queue.take(responses);
        assert.strictEqual(chunk._tag, "Chunk");
        assert.deepStrictEqual(chunk._tag === "Chunk" ? chunk.values : [], [
          {
            version: 1,
            type: "settingsUpdated",
            payload: { settings: { ...encodeSettings("weave"), worktreeProvider } },
          },
        ]);
      }).pipe(Effect.scoped, Effect.provide(RpcSerialization.layerJson)),
  );

  it.each([
    {
      name: "the fetched config's worktree provider",
      method: WS_METHODS.serverGetConfig,
      current: { settings: encodeSettings("weave") },
      older: { settings: { ...encodeSettings("weave"), worktreeProvider: "t3" } },
    },
    {
      name: "saved settings' worktree provider",
      method: WS_METHODS.serverUpdateSettings,
      current: encodeSettings("weave"),
      older: { ...encodeSettings("weave"), worktreeProvider: "t3" },
    },
    {
      name: "bookmark notification sources",
      method: WS_METHODS.notificationsUpdate,
      current: { items: [encodeNotification("agent"), encodeNotification("bookmark")] },
      older: {
        items: [
          encodeNotification("agent"),
          {
            ...encodeNotification("bookmark"),
            source: { kind: "status-source", sourceId: "bookmark-1" },
          },
        ],
      },
    },
  ])("gives the pre-rename mobile build older values for $name", ({ method, current, older }) => {
    assert.deepStrictEqual(respond(method, current), older);
    assert.deepStrictEqual(respond(method, current, CURRENT_CAPABILITIES), current);
  });

  it("keeps bookmark sources for clients that declared bookmark reminders", () => {
    const update = { items: [encodeNotification("bookmark")] };
    assert.strictEqual(
      respond(WS_METHODS.notificationsUpdate, update, RENAMED_CAPABILITIES),
      update,
    );
  });

  it("returns a response unchanged when nothing in it needs an older value", () => {
    const snapshot = {
      type: "snapshot",
      unreadCount: 1,
      maxUnreadSeverity: "info",
      items: [encodeNotification("agent")],
    };
    assert.strictEqual(respond(WS_METHODS.notificationsSubscribe, snapshot), snapshot);
    const settings = encodeSettings("xwing");
    assert.strictEqual(respond(WS_METHODS.serverUpdateSettings, settings), settings);
  });
});

// Frozen copy of the literals the mobile build from before the Weave rename accepts; it decodes
// these fields strictly, so one value outside a set fails the response. A new or renamed value
// fails here until it gets a capability and a mapping in clientWireCompat.ts; never widen a set.
const PRE_RENAME_WORKTREE_PROVIDERS: ReadonlyArray<string> = ["t3", "xwing", "off"];
// Clients built before expired_credential, through the Weave-literals build, accept only these.
const PRE_EXPIRY_AUTH_INVALID_REASONS: ReadonlyArray<string> = [
  "missing_credential",
  "invalid_credential",
];
const PreRenameNotificationSource = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("status-source"), sourceId: Schema.NonEmptyString }),
  Schema.Struct({
    kind: Schema.Literal("automation"),
    scheduledTaskId: Schema.NonEmptyString,
    runId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("review"),
    scheduledTaskId: Schema.NonEmptyString,
    runId: Schema.NonEmptyString,
    findingId: Schema.NonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("agent"), threadId: Schema.NonEmptyString }),
]);
const isPreRenameNotificationSource = Schema.is(PreRenameNotificationSource);
const PRE_RENAME_TILE_AREAS = [
  "device",
  "side-chat",
  "pull-request",
  "chat",
  "browser",
  "terminal",
  "files",
  "notes",
  "diff",
  "pull-requests",
] as const;
type PreRenameTileNode =
  | { readonly kind: "group"; readonly areas: ReadonlyArray<string> }
  | {
      readonly kind: "split";
      readonly axis: string;
      readonly ratio: number;
      readonly first: PreRenameTileNode;
      readonly second: PreRenameTileNode;
    };
const PreRenameTileNode: Schema.Codec<PreRenameTileNode> = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("group"),
    areas: Schema.Array(Schema.Literals(PRE_RENAME_TILE_AREAS)).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(8),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("split"),
    axis: Schema.Literals(["horizontal", "vertical"]),
    ratio: Schema.Number.check(Schema.isBetween({ minimum: 0.1, maximum: 0.9 })),
    first: Schema.suspend(() => PreRenameTileNode),
    second: Schema.suspend(() => PreRenameTileNode),
  }),
]);
const isPreRenameTileSettings = Schema.is(
  Schema.Struct({
    tileLayouts: Schema.Array(
      Schema.Struct({ id: Schema.String, name: Schema.String, root: PreRenameTileNode }),
    ),
  }),
);
// NotificationService sends alert reports as automation sources and leaves other reports out of
// the notification stream, so no `report` source reaches a client.
const SOURCES_NEVER_SENT: ReadonlyArray<string> = ["report"];

/** Every literal the schema's type side allows at `field`, through unions. */
function currentLiterals(schema: Schema.Top, field?: string): ReadonlyArray<string> {
  const collect = (ast: SchemaAST.AST): ReadonlyArray<string> => {
    if (ast._tag === "Literal") return typeof ast.literal === "string" ? [ast.literal] : [];
    if (ast._tag === "Union") return ast.types.flatMap(collect);
    if (ast._tag === "Objects" && field !== undefined) {
      const property = ast.propertySignatures.find((signature) => signature.name === field);
      return property === undefined ? [] : collect(SchemaAST.toType(property.type));
    }
    return [];
  };
  return [...new Set(collect(SchemaAST.toType(schema.ast)))];
}

describe("responses decode in the mobile build from before the Weave rename", () => {
  it("maps every worktree provider in config and settings to one it accepts", () => {
    for (const value of currentLiterals(WorktreeProvider)) {
      const settings = encodeSettings(value);
      for (const mapped of [
        (
          respond(WS_METHODS.subscribeServerConfig, { type: "snapshot", config: { settings } }) as {
            config: { settings: { worktreeProvider: string } };
          }
        ).config.settings,
        (
          respond(WS_METHODS.subscribeServerConfig, {
            type: "settingsUpdated",
            payload: { settings },
          }) as { payload: { settings: { worktreeProvider: string } } }
        ).payload.settings,
        (
          respond(WS_METHODS.serverGetConfig, { settings }) as {
            settings: { worktreeProvider: string };
          }
        ).settings,
        respond(WS_METHODS.serverUpdateSettings, settings) as { worktreeProvider: string },
      ]) {
        assert.include(PRE_RENAME_WORKTREE_PROVIDERS, mapped.worktreeProvider, value);
      }
    }
  });

  it.each([WS_METHODS.notificationsSubscribe, WS_METHODS.notificationsUpdate])(
    "maps every notification source %s sends to one it accepts",
    (method) => {
      for (const kind of currentLiterals(NotificationSource, "kind")) {
        if (SOURCES_NEVER_SENT.includes(kind)) continue;
        const mapped = respond(method, { items: [encodeNotification(kind)] }) as {
          items: ReadonlyArray<{ source: unknown }>;
        };
        assert.isTrue(isPreRenameNotificationSource(mapped.items[0]?.source), kind);
      }
    },
  );
});

describe("auth failure reasons", () => {
  it.each([null, BUILD_8_CAPABILITIES, RENAMED_CAPABILITIES, WEAVE_LITERALS_CAPABILITIES])(
    "map every reason to one a client declaring %s accepts",
    (declared) => {
      for (const reason of currentLiterals(EnvironmentAuthInvalidReason)) {
        assert.include(
          PRE_EXPIRY_AUTH_INVALID_REASONS,
          clientAuthInvalidReason(
            reason as EnvironmentAuthInvalidReason,
            readClientWireCapabilities(declared),
          ),
          reason,
        );
      }
    },
  );

  it("sends each named reason only to clients that declared it", () => {
    const expiredOnly = readClientWireCapabilities(CURRENT_CAPABILITIES);
    const both = readClientWireCapabilities(
      `${CURRENT_CAPABILITIES},${REVOKED_CREDENTIAL_REASON_CAPABILITY}`,
    );
    assert.strictEqual(
      clientAuthInvalidReason("expired_credential", expiredOnly),
      "expired_credential",
    );
    assert.strictEqual(
      clientAuthInvalidReason("revoked_credential", expiredOnly),
      "invalid_credential",
    );
    assert.strictEqual(clientAuthInvalidReason("revoked_credential", both), "revoked_credential");
    const proofs = readClientWireCapabilities(SERVER_PROOF_REASONS_CAPABILITY);
    for (const reason of ["stale_proof", "proof_required"] as const) {
      assert.strictEqual(clientAuthInvalidReason(reason, both), "invalid_credential");
      assert.strictEqual(clientAuthInvalidReason(reason, proofs), reason);
    }
  });
});

describe("saved tile layouts in the mobile build from before the Weave rename", () => {
  type TileSettings = { readonly tileLayouts: ReadonlyArray<{ readonly root: SavedTileNode }> };
  const group = (area: TileLayoutArea): SavedTileNode => ({ kind: "group", areas: [area] });
  const split = (ratio: number, first: SavedTileNode, second: SavedTileNode): SavedTileNode => ({
    kind: "split",
    axis: "horizontal",
    ratio,
    first,
    second,
  });
  const settings = encodeSettingsValue(
    decodeSettings({
      tileLayouts: [
        { id: "wide", name: "Wide", root: split(0.5, group("chat"), group("terminal")) },
        {
          id: "edge",
          name: "Edge",
          root: split(0.001, group("chat"), split(0.95, group("notes"), group("files"))),
        },
      ],
    }),
  );
  const responses = (value: unknown) =>
    [
      {
        method: WS_METHODS.subscribeServerConfig,
        response: { type: "snapshot", config: { settings: value } },
        settings: (mapped: unknown) =>
          (mapped as { config: { settings: unknown } }).config.settings,
      },
      {
        method: WS_METHODS.subscribeServerConfig,
        response: { type: "settingsUpdated", payload: { settings: value } },
        settings: (mapped: unknown) =>
          (mapped as { payload: { settings: unknown } }).payload.settings,
      },
      {
        method: WS_METHODS.serverGetConfig,
        response: { settings: value },
        settings: (mapped: unknown) => (mapped as { settings: unknown }).settings,
      },
      {
        method: WS_METHODS.serverUpdateSettings,
        response: value,
        settings: (mapped: unknown) => mapped,
      },
    ] as const;

  it("clamps split ratios into the range it accepts", () => {
    assert.isFalse(isPreRenameTileSettings(settings));
    for (const { method, response, settings: read } of responses(settings)) {
      const mapped = read(respond(method, response)) as TileSettings;
      assert.isTrue(isPreRenameTileSettings(mapped), method);
      assert.deepStrictEqual(
        mapped.tileLayouts.map((layout) => layout.root),
        [
          split(0.5, group("chat"), group("terminal")),
          split(0.1, group("chat"), split(0.9, group("notes"), group("files"))),
        ],
      );
    }
  });

  it.each([RENAMED_CAPABILITIES, CURRENT_CAPABILITIES])(
    "sends split ratios unchanged to a client that declared %s",
    (declared) => {
      for (const { method, response, settings: read } of responses(settings)) {
        const mapped = read(respond(method, response, declared)) as TileSettings;
        assert.strictEqual(mapped.tileLayouts, (settings as TileSettings).tileLayouts, method);
      }
    },
  );
});
