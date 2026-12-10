import {
  BOOKMARK_REMINDER_NOTIFICATIONS_CAPABILITY,
  WEAVE_WIRE_LITERALS_CAPABILITY,
  WS_METHODS,
} from "@weave/contracts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type { RpcServer } from "effect/rpc";

/**
 * Wire values the connected client declared through `clientCapabilities`. A client built before a
 * value existed decodes responses strictly, so one unknown value fails the whole response.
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

const rename =
  (from: string, to: string): Mapper =>
  (value) =>
    value === from ? to : value;

/** Applies `map` at `path` in an encoded value; `[]` steps into every array element. */
const at = (path: ReadonlyArray<string>, map: Mapper): Mapper =>
  path.reduceRight<Mapper>(
    (inner, key) =>
      key === "[]"
        ? (value) => (Array.isArray(value) ? value.map(inner) : value)
        : (value) =>
            isWireObject(value) && key in value ? { ...value, [key]: inner(value[key]) } : value,
    map,
  );

const pipeAll =
  (...mappers: ReadonlyArray<Mapper>): Mapper =>
  (value) =>
    mappers.reduce((current, map) => map(current), value);

const legacySettings = (path: ReadonlyArray<string>) =>
  at([...path, "worktreeProvider"], rename("weave", "t3"));

const legacyConfig = (path: ReadonlyArray<string>) =>
  pipeAll(
    legacySettings([...path, "settings"]),
    at(
      [...path, "environment", "capabilities", "serverInstallation", "kind"],
      rename("weave-launcher", "t3-launcher"),
    ),
  );

// Older inboxes know no `report` or `bookmark` source. `status-source` is their generic kind, and
// they open a notification's thread from its `threadId`, so the item keeps its link and its count.
const legacyNotificationSource =
  (client: ClientWireCapabilities): Mapper =>
  (source) => {
    if (!isWireObject(source)) return source;
    if (source.kind === "report" && !client.weaveWireLiterals) {
      return { kind: "status-source", sourceId: source.authorId };
    }
    if (source.kind === "bookmark" && !client.bookmarkReminderNotifications) {
      return { kind: "status-source", sourceId: source.bookmarkId };
    }
    return source;
  };

/**
 * Maps each RPC response a client without a capability cannot decode to the values it knows, by
 * method. The values are encoded wire shapes, so stored data and services keep the current names.
 */
export function legacyResponseMappers(client: ClientWireCapabilities): ReadonlyMap<string, Mapper> {
  const mappers = new Map<string, Mapper>();
  if (!client.weaveWireLiterals) {
    const unknownProcess = rename("unknown-weave", "unknown-t3");
    const insightCategory = rename("weave", "t3");
    mappers.set(
      WS_METHODS.subscribeServerConfig,
      pipeAll(legacyConfig(["config"]), legacySettings(["payload", "settings"])),
    );
    mappers.set(WS_METHODS.serverGetConfig, legacyConfig([]));
    mappers.set(WS_METHODS.serverUpdateSettings, legacySettings([]));
    mappers.set(
      WS_METHODS.subscribeResourceTelemetry,
      at(["processes", "[]", "category"], unknownProcess),
    );
    mappers.set(
      WS_METHODS.serverGetResourceTelemetryHistory,
      at(["topProcesses", "[]", "category"], unknownProcess),
    );
    mappers.set(
      WS_METHODS.serverRetryResourceTelemetry,
      at(["snapshot", "processes", "[]", "category"], unknownProcess),
    );
    mappers.set(
      WS_METHODS.threadInsightsGet,
      at(["footprints", "[]", "parts", "[]", "category"], insightCategory),
    );
    mappers.set(
      WS_METHODS.threadContextGet,
      at(["records", "[]", "instructions", "[]", "parts", "[]", "category"], insightCategory),
    );
    mappers.set(
      WS_METHODS.threadDefaultContextGet,
      at(["items", "[]", "category"], insightCategory),
    );
  }
  if (!client.weaveWireLiterals || !client.bookmarkReminderNotifications) {
    const notifications = at(["items", "[]", "source"], legacyNotificationSource(client));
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
