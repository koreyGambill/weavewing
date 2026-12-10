import { assert, describe, it } from "@effect/vitest";
import {
  BOOKMARK_REMINDER_NOTIFICATIONS_CAPABILITY,
  DefaultContextItem,
  InstructionFootprintPart,
  Notification,
  NotificationSource,
  ResourceTelemetryProcessCategory,
  ServerConfigStreamEvent,
  ServerInstallation,
  ServerSettings,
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
  legacyResponseMappers,
  readClientWireCapabilities,
  withClientWireCapabilities,
} from "./clientWireCompat.ts";

const preRenameClient = readClientWireCapabilities(
  "settingsSecretReferences,scheduledTaskSkippedStatus,automations",
);
const currentClient = readClientWireCapabilities(
  `${WEAVE_WIRE_LITERALS_CAPABILITY},${BOOKMARK_REMINDER_NOTIFICATIONS_CAPABILITY}`,
);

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

const respond = (method: string, value: unknown, client = preRenameClient) =>
  (legacyResponseMappers(client).get(method) ?? ((same: unknown) => same))(value);

describe("client wire compatibility", () => {
  it.effect.each([
    { declared: "settingsSecretReferences,automations", worktreeProvider: "t3" },
    { declared: WEAVE_WIRE_LITERALS_CAPABILITY, worktreeProvider: "weave" },
  ])(
    "streams settings updates with worktree provider $worktreeProvider when the client declared $declared",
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
      name: "the config snapshot's worktree provider and launcher install",
      method: WS_METHODS.subscribeServerConfig,
      current: {
        type: "snapshot",
        config: {
          settings: { worktreeProvider: "weave" },
          environment: {
            capabilities: {
              serverInstallation: { kind: "weave-launcher", launcher: "/l", baseDir: "/b" },
            },
          },
        },
      },
      older: {
        type: "snapshot",
        config: {
          settings: { worktreeProvider: "t3" },
          environment: {
            capabilities: {
              serverInstallation: { kind: "t3-launcher", launcher: "/l", baseDir: "/b" },
            },
          },
        },
      },
    },
    {
      name: "the fetched config's worktree provider",
      method: WS_METHODS.serverGetConfig,
      current: { settings: { worktreeProvider: "weave" } },
      older: { settings: { worktreeProvider: "t3" } },
    },
    {
      name: "live telemetry process categories",
      method: WS_METHODS.subscribeResourceTelemetry,
      current: { processes: [{ category: "unknown-weave" }, { category: "server" }] },
      older: { processes: [{ category: "unknown-t3" }, { category: "server" }] },
    },
    {
      name: "telemetry history process categories",
      method: WS_METHODS.serverGetResourceTelemetryHistory,
      current: { topProcesses: [{ category: "unknown-weave" }] },
      older: { topProcesses: [{ category: "unknown-t3" }] },
    },
    {
      name: "retried telemetry process categories",
      method: WS_METHODS.serverRetryResourceTelemetry,
      current: { snapshot: { processes: [{ category: "unknown-weave" }] } },
      older: { snapshot: { processes: [{ category: "unknown-t3" }] } },
    },
    {
      name: "instruction footprint categories",
      method: WS_METHODS.threadInsightsGet,
      current: { footprints: [{ parts: [{ category: "weave" }, { category: "custom" }] }] },
      older: { footprints: [{ parts: [{ category: "t3" }, { category: "custom" }] }] },
    },
    {
      name: "turn context categories",
      method: WS_METHODS.threadContextGet,
      current: { records: [{ instructions: [{ parts: [{ category: "weave" }] }] }] },
      older: { records: [{ instructions: [{ parts: [{ category: "t3" }] }] }] },
    },
    {
      name: "default context categories",
      method: WS_METHODS.threadDefaultContextGet,
      current: { items: [{ category: "weave" }] },
      older: { items: [{ category: "t3" }] },
    },
    {
      name: "report and bookmark notification sources",
      method: WS_METHODS.notificationsUpdate,
      current: { items: [encodeNotification("report"), encodeNotification("bookmark")] },
      older: {
        items: [
          {
            ...encodeNotification("report"),
            source: { kind: "status-source", sourceId: "author-1" },
          },
          {
            ...encodeNotification("bookmark"),
            source: { kind: "status-source", sourceId: "bookmark-1" },
          },
        ],
      },
    },
  ])("gives a pre-rename client older names for $name", ({ method, current, older }) => {
    assert.deepStrictEqual(respond(method, current), older);
    assert.deepStrictEqual(respond(method, current, currentClient), current);
  });

  it("maps only the notification sources a client did not declare", () => {
    const snapshot = {
      type: "snapshot",
      unreadCount: 2,
      maxUnreadSeverity: "info",
      items: [encodeNotification("report"), encodeNotification("bookmark")],
    };
    const mapped = respond(
      WS_METHODS.notificationsSubscribe,
      snapshot,
      readClientWireCapabilities(WEAVE_WIRE_LITERALS_CAPABILITY),
    );
    assert.deepStrictEqual(mapped, {
      ...snapshot,
      items: [
        encodeNotification("report"),
        {
          ...encodeNotification("bookmark"),
          source: { kind: "status-source", sourceId: "bookmark-1" },
        },
      ],
    });
  });
});

// Frozen copy of the literals clients built before the Weave rename accept; they decode these
// fields strictly, so one value outside a set fails the response. A new or renamed value fails
// here until it gets a capability and a mapping in clientWireCompat.ts; never widen a set.
const PRE_RENAME_LITERALS = {
  worktreeProvider: ["t3", "xwing", "off"],
  serverInstallationKind: ["npx", "pnpm-dlx", "bunx", "npm-global", "t3-launcher"],
  processCategory: [
    "server",
    "server-child",
    "provider-root",
    "terminal-root",
    "electron-main",
    "electron-renderer",
    "electron-gpu",
    "electron-utility",
    "resource-monitor",
    "unknown-t3",
  ],
  insightCategory: ["t3", "app-context", "custom", "files", "skills", "tools"],
} as const;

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

const valueAt = (value: unknown, path: ReadonlyArray<string | number>): unknown =>
  path.reduce<unknown>(
    (current, key) =>
      typeof current === "object" && current !== null
        ? (current as Record<string | number, unknown>)[key]
        : undefined,
    value,
  );

describe("responses decode in clients built before the Weave rename", () => {
  const insightCategories = [
    ...new Set([
      ...currentLiterals(InstructionFootprintPart, "category"),
      ...currentLiterals(DefaultContextItem, "category"),
    ]),
  ];
  it.each([
    {
      field: "snapshot worktree provider",
      method: WS_METHODS.subscribeServerConfig,
      values: currentLiterals(WorktreeProvider),
      payload: (value: string) => ({
        type: "snapshot",
        config: { settings: encodeSettings(value) },
      }),
      path: ["config", "settings", "worktreeProvider"],
      allowed: PRE_RENAME_LITERALS.worktreeProvider,
    },
    {
      field: "settings update worktree provider",
      method: WS_METHODS.subscribeServerConfig,
      values: currentLiterals(WorktreeProvider),
      payload: (value: string) => ({
        type: "settingsUpdated",
        payload: { settings: encodeSettings(value) },
      }),
      path: ["payload", "settings", "worktreeProvider"],
      allowed: PRE_RENAME_LITERALS.worktreeProvider,
    },
    {
      field: "saved settings worktree provider",
      method: WS_METHODS.serverUpdateSettings,
      values: currentLiterals(WorktreeProvider),
      payload: encodeSettings,
      path: ["worktreeProvider"],
      allowed: PRE_RENAME_LITERALS.worktreeProvider,
    },
    {
      field: "server installation kind",
      method: WS_METHODS.subscribeServerConfig,
      values: currentLiterals(ServerInstallation, "kind"),
      payload: (kind: string) => ({
        type: "snapshot",
        config: { environment: { capabilities: { serverInstallation: { kind } } } },
      }),
      path: ["config", "environment", "capabilities", "serverInstallation", "kind"],
      allowed: PRE_RENAME_LITERALS.serverInstallationKind,
    },
    {
      field: "telemetry process category",
      method: WS_METHODS.subscribeResourceTelemetry,
      values: currentLiterals(ResourceTelemetryProcessCategory),
      payload: (category: string) => ({ processes: [{ category }] }),
      path: ["processes", 0, "category"],
      allowed: PRE_RENAME_LITERALS.processCategory,
    },
    {
      field: "telemetry history process category",
      method: WS_METHODS.serverGetResourceTelemetryHistory,
      values: currentLiterals(ResourceTelemetryProcessCategory),
      payload: (category: string) => ({ topProcesses: [{ category }] }),
      path: ["topProcesses", 0, "category"],
      allowed: PRE_RENAME_LITERALS.processCategory,
    },
    {
      field: "insight footprint category",
      method: WS_METHODS.threadInsightsGet,
      values: insightCategories,
      payload: (category: string) => ({ footprints: [{ parts: [{ category }] }] }),
      path: ["footprints", 0, "parts", 0, "category"],
      allowed: PRE_RENAME_LITERALS.insightCategory,
    },
    {
      field: "default context category",
      method: WS_METHODS.threadDefaultContextGet,
      values: insightCategories,
      payload: (category: string) => ({ items: [{ category }] }),
      path: ["items", 0, "category"],
      allowed: PRE_RENAME_LITERALS.insightCategory,
    },
  ])("maps every $field to one they accept", ({ method, values, payload, path, allowed }) => {
    const accepted: ReadonlyArray<string> = allowed;
    for (const value of values) {
      assert.include(accepted, valueAt(respond(method, payload(value)), path), value);
    }
  });

  it.each([WS_METHODS.notificationsSubscribe, WS_METHODS.notificationsUpdate])(
    "maps every notification source %s sends to one they accept",
    (method) => {
      for (const kind of currentLiterals(NotificationSource, "kind")) {
        const mapped = respond(method, { items: [encodeNotification(kind)] });
        assert.isTrue(isPreRenameNotificationSource(valueAt(mapped, ["items", 0, "source"])), kind);
      }
    },
  );
});
