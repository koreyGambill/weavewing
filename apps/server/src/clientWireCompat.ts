import {
  BOOKMARK_REMINDER_NOTIFICATIONS_CAPABILITY,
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
}

export function readClientWireCapabilities(param: string | null): ClientWireCapabilities {
  const declared = new Set(param?.split(",") ?? []);
  return {
    weaveWireLiterals: declared.has(WEAVE_WIRE_LITERALS_CAPABILITY),
    bookmarkReminderNotifications: declared.has(BOOKMARK_REMINDER_NOTIFICATIONS_CAPABILITY),
  };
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

const worktreeProvider = (path: ReadonlyArray<string>) =>
  at([...path, "worktreeProvider"], (value) => (value === "weave" ? "t3" : value));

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
  if (!client.weaveWireLiterals) {
    const settings = worktreeProvider(["settings"]);
    const updatedSettings = worktreeProvider(["payload", "settings"]);
    const snapshotSettings = worktreeProvider(["config", "settings"]);
    mappers.set(WS_METHODS.subscribeServerConfig, (event) =>
      updatedSettings(snapshotSettings(event)),
    );
    mappers.set(WS_METHODS.serverGetConfig, settings);
    mappers.set(WS_METHODS.serverUpdateSettings, worktreeProvider([]));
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
