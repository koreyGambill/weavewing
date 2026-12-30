import {
  BOOKMARK_REMINDER_NOTIFICATIONS_CAPABILITY,
  type EnvironmentAuthInvalidReason,
  EXPIRED_CREDENTIAL_REASON_CAPABILITY,
  REVOKED_CREDENTIAL_REASON_CAPABILITY,
  SERVER_PROOF_REASONS_CAPABILITY,
  WEAVE_WIRE_LITERALS_CAPABILITY,
  WS_METHODS,
} from "@weave/contracts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type { RpcServer } from "effect/rpc";

/**
 * Wire values the connected client declared through `clientCapabilities`. The mobile app built
 * before the Weave rename decodes responses strictly, so one unknown value fails the whole response.
 */
export interface ClientWireCapabilities {
  readonly weaveWireLiterals: boolean;
  readonly bookmarkReminderNotifications: boolean;
  readonly expiredCredentialReason: boolean;
  readonly revokedCredentialReason: boolean;
  readonly serverProofReasons: boolean;
}

export function readClientWireCapabilities(param: string | null): ClientWireCapabilities {
  const declared = new Set(param?.split(",") ?? []);
  return {
    weaveWireLiterals: declared.has(WEAVE_WIRE_LITERALS_CAPABILITY),
    bookmarkReminderNotifications: declared.has(BOOKMARK_REMINDER_NOTIFICATIONS_CAPABILITY),
    expiredCredentialReason: declared.has(EXPIRED_CREDENTIAL_REASON_CAPABILITY),
    revokedCredentialReason: declared.has(REVOKED_CREDENTIAL_REASON_CAPABILITY),
    serverProofReasons: declared.has(SERVER_PROOF_REASONS_CAPABILITY),
  };
}

/**
 * The auth failure reason a client can decode. Older clients know no `expired_credential` or
 * `revoked_credential`, and failing to decode a 401 would send them into a retry loop instead of asking to pair again.
 */
export function clientAuthInvalidReason(
  reason: EnvironmentAuthInvalidReason,
  client: ClientWireCapabilities,
): EnvironmentAuthInvalidReason {
  return (reason === "expired_credential" && !client.expiredCredentialReason) ||
    (reason === "revoked_credential" && !client.revokedCredentialReason) ||
    ((reason === "stale_proof" || reason === "proof_required") && !client.serverProofReasons)
    ? "invalid_credential"
    : reason;
}

type Mapper = (value: unknown) => unknown;
type WireObject = Readonly<Record<string, unknown>>;

const isWireObject = (value: unknown): value is WireObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Applies `map` at `path` in an encoded value, copying only what it changes. */
const at = (path: ReadonlyArray<string>, map: Mapper): Mapper =>
  path.reduceRight<Mapper>(
    (inner, key) => (value) => {
      if (!isWireObject(value) || !(key in value)) return value;
      const next = inner(value[key]);
      return next === value[key] ? value : { ...value, [key]: next };
    },
    map,
  );

const legacyWorktreeProvider = at(["worktreeProvider"], (value) =>
  value === "weave" ? "t3" : value,
);

// The mobile build from before bookmark reminders rejects a saved layout's split ratio outside
// 0.1..0.9, and with it the whole settings value.
const legacyTileSplit: Mapper = (node) => {
  if (!isWireObject(node) || node.kind !== "split") return node;
  const ratio =
    typeof node.ratio === "number" ? Math.min(0.9, Math.max(0.1, node.ratio)) : node.ratio;
  const first = legacyTileSplit(node.first);
  const second = legacyTileSplit(node.second);
  return ratio === node.ratio && first === node.first && second === node.second
    ? node
    : { ...node, ratio, first, second };
};

const legacyTileLayouts = at(["tileLayouts"], (layouts) => {
  if (!Array.isArray(layouts)) return layouts;
  const next = layouts.map(at(["root"], legacyTileSplit));
  return next.some((layout, index) => layout !== layouts[index]) ? next : layouts;
});

// The mobile inbox from before bookmark reminders knows no `bookmark` source. `status-source` is its
// generic kind, and it opens a notification's thread from `threadId`, so the item keeps its link and
// its place in the unread count.
const legacyNotificationItem: Mapper = (item) =>
  isWireObject(item) && isWireObject(item.source) && item.source.kind === "bookmark"
    ? { ...item, source: { kind: "status-source", sourceId: item.source.bookmarkId } }
    : item;

const legacyNotificationItems: Mapper = (items) => {
  if (!Array.isArray(items)) return items;
  const next = items.map(legacyNotificationItem);
  return next.some((item, index) => item !== items[index]) ? next : items;
};

/**
 * Maps each RPC response a client without a capability cannot decode to the values it knows, by
 * method. The values are encoded wire shapes, so stored data and services keep the current names.
 */
export function legacyResponseMappers(client: ClientWireCapabilities): ReadonlyMap<string, Mapper> {
  const mappers = new Map<string, Mapper>();
  const settingsMappers: Array<Mapper> = [];
  if (!client.weaveWireLiterals) settingsMappers.push(legacyWorktreeProvider);
  if (!client.bookmarkReminderNotifications) settingsMappers.push(legacyTileLayouts);
  if (settingsMappers.length > 0) {
    const settings: Mapper = (value) => settingsMappers.reduce((next, map) => map(next), value);
    const updatedSettings = at(["payload", "settings"], settings);
    const snapshotSettings = at(["config", "settings"], settings);
    mappers.set(WS_METHODS.subscribeServerConfig, (event) =>
      updatedSettings(snapshotSettings(event)),
    );
    mappers.set(WS_METHODS.serverGetConfig, at(["settings"], settings));
    mappers.set(WS_METHODS.serverUpdateSettings, settings);
  }
  if (!client.bookmarkReminderNotifications) {
    const notifications = at(["items"], legacyNotificationItems);
    mappers.set(WS_METHODS.notificationsSubscribe, notifications);
    mappers.set(WS_METHODS.notificationsUpdate, notifications);
  }
  return mappers;
}

/**
 * The RPC protocol as one connection sees it: each success value or stream chunk of a mapped method
 * passes through its mapper after encoding. A client that declared every capability gets the
 * protocol unchanged.
 */
export function withClientWireCapabilities(
  protocol: RpcServer.Protocol["Service"],
  client: ClientWireCapabilities,
): RpcServer.Protocol["Service"] {
  const mappers = legacyResponseMappers(client);
  if (mappers.size === 0) return protocol;
  const requests = new Map<string, Mapper>();
  const key = (clientId: number, requestId: unknown) => `${clientId}:${String(requestId)}`;
  return {
    ...protocol,
    run: (write) =>
      protocol.run((clientId, message) =>
        Effect.suspend(() => {
          if (message._tag === "Request") {
            const mapper = mappers.get(message.tag);
            if (mapper) requests.set(key(clientId, message.id), mapper);
          }
          return write(clientId, message);
        }),
      ),
    send: (clientId, response, transferables) =>
      Effect.suspend(() => {
        if (response._tag !== "Chunk" && response._tag !== "Exit") {
          return protocol.send(clientId, response, transferables);
        }
        const requestKey = key(clientId, response.requestId);
        const mapper = requests.get(requestKey);
        if (!mapper) return protocol.send(clientId, response, transferables);
        if (response._tag === "Chunk") {
          return protocol.send(
            clientId,
            { ...response, values: Arr.map(response.values, mapper) },
            transferables,
          );
        }
        requests.delete(requestKey);
        return protocol.send(
          clientId,
          response.exit._tag === "Success"
            ? { ...response, exit: { ...response.exit, value: mapper(response.exit.value) } }
            : response,
          transferables,
        );
      }),
  };
}
