import type {
  AuthClientMetadata,
  AuthClientMetadataDeviceType,
  AuthClientPresentationMetadata,
} from "@weave/contracts";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Digest is effectful; the cookie name stays a plain function.
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import { normalizeHostname } from "@weave/shared/hostClassification";
import * as Mac from "effect/crypto/Mac";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";

const SESSION_COOKIE_NAME = "weave_session";

/** Cookies span ports; use separate names for servers sharing a hostname. */
export function resolveSessionCookieName(input: {
  readonly mode: "web" | "desktop";
  readonly port: number;
  readonly host: string | undefined;
  readonly instanceKey: string;
  readonly environmentId: string;
  readonly development: boolean;
}): string {
  if (input.mode === "desktop") {
    return `${SESSION_COOKIE_NAME}_${input.port}`;
  }

  const instanceHash = NodeCrypto.createHash("sha256")
    .update(
      !input.development && isRemoteReachableHost(input.host)
        ? input.environmentId
        : input.instanceKey,
    )
    .digest("hex")
    .slice(0, 12);

  if (!input.development && isRemoteReachableHost(input.host)) {
    return `${SESSION_COOKIE_NAME}_${instanceHash}`;
  }

  return `${SESSION_COOKIE_NAME}_${input.port}_${instanceHash}`;
}

/** Cookies named before the Weave rename; a browser holding one stays signed in. */
const LEGACY_SESSION_COOKIE_NAME = "t3_session";

/**
 * Names a session cookie may still carry: the pre-rename form of the current name, and the
 * unsuffixed name a remote-reachable web server once used.
 */
export function resolveLegacySessionCookieNames(
  input: Parameters<typeof resolveSessionCookieName>[0],
): ReadonlyArray<string> {
  const suffix = resolveSessionCookieName(input).slice(SESSION_COOKIE_NAME.length);
  return input.mode === "web" && !input.development && isRemoteReachableHost(input.host)
    ? [`${LEGACY_SESSION_COOKIE_NAME}${suffix}`, LEGACY_SESSION_COOKIE_NAME]
    : [`${LEGACY_SESSION_COOKIE_NAME}${suffix}`];
}

/**
 * The loopback address a server given `host` listens on, or undefined when it may listen beyond
 * this machine. Unset means 127.0.0.1. Only a loopback literal or `localhost` counts: Node listens
 * on every interface for an empty host, and any other name resolves through DNS.
 */
export function loopbackBindAddress(host: string | undefined): string | undefined {
  if (host === undefined) return "127.0.0.1";
  const address = normalizeHostname(host);
  if (address === "localhost") return "127.0.0.1";
  return (NodeNet.isIPv4(address) && address.startsWith("127.")) || address === "::1"
    ? address
    : undefined;
}

export const isRemoteReachableHost = (host: string | undefined): boolean =>
  loopbackBindAddress(host) === undefined;

export function base64UrlEncode(input: string | Uint8Array): string {
  return typeof input === "string"
    ? Base64Url.encode(new TextEncoder().encode(input))
    : Base64Url.encode(input);
}

export function base64UrlDecodeUtf8(input: string): string {
  return Result.getOrThrow(Base64Url.decodeString(input));
}

export function timingSafeEqualBase64Url(left: string, right: string): boolean {
  const leftBytes = Base64Url.decode(left);
  const rightBytes = Base64Url.decode(right);
  return (
    Result.isSuccess(leftBytes) &&
    Result.isSuccess(rightBytes) &&
    Mac.timingSafeEqual(leftBytes.success, rightBytes.success)
  );
}

function normalizeNonEmptyString(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeIpAddress(value: string | null | undefined): string | undefined {
  const normalized = normalizeNonEmptyString(value);
  if (!normalized) {
    return undefined;
  }
  return normalized.startsWith("::ffff:") ? normalized.slice("::ffff:".length) : normalized;
}

function inferDeviceType(userAgent: string | undefined): AuthClientMetadataDeviceType {
  if (!userAgent) {
    return "unknown";
  }

  const normalized = userAgent.toLowerCase();
  if (/bot|crawler|spider|slurp|curl|wget/.test(normalized)) {
    return "bot";
  }
  if (/ipad|tablet/.test(normalized)) {
    return "tablet";
  }
  if (/iphone|android.+mobile|mobile/.test(normalized)) {
    return "mobile";
  }
  return "desktop";
}

function inferBrowser(userAgent: string | undefined): string | undefined {
  if (!userAgent) {
    return undefined;
  }
  const normalized = userAgent.toLowerCase();
  if (/edg(?:e|a|ios)?\//.test(normalized)) return "Edge";
  if (/opr\/|opios\//.test(normalized)) return "Opera";
  if (/firefox\/|fxios\//.test(normalized)) return "Firefox";
  if (/electron\//.test(normalized)) return "Electron";
  if (/chrome\//.test(normalized) || /crios\//.test(normalized)) return "Chrome";
  if (/safari\//.test(normalized) && !/chrome\//.test(normalized)) return "Safari";
  return undefined;
}

function inferOs(userAgent: string | undefined): string | undefined {
  if (!userAgent) {
    return undefined;
  }
  const normalized = userAgent.toLowerCase();
  if (/iphone|ipad|ipod/.test(normalized)) return "iOS";
  if (/android/.test(normalized)) return "Android";
  if (/mac os x|macintosh/.test(normalized)) return "macOS";
  if (/windows nt/.test(normalized)) return "Windows";
  if (/linux/.test(normalized)) return "Linux";
  return undefined;
}

function readRemoteAddressFromSource(source: unknown): string | undefined {
  if (!source || typeof source !== "object") {
    return undefined;
  }

  const candidate = source as {
    readonly remoteAddress?: string | null;
    readonly socket?: {
      readonly remoteAddress?: string | null;
    };
  };

  return normalizeIpAddress(candidate.socket?.remoteAddress ?? candidate.remoteAddress);
}

const isLoopbackIpAddress = (address: string): boolean =>
  (NodeNet.isIPv4(address) && address.startsWith("127.")) || address === "::1";

const remotePeerSockets = new WeakMap<object, { readonly address: string | undefined }>();

/**
 * Marks a loopback connection, such as a tunnel listener's, as a remote peer's: its requests lose
 * the local exemption from sign-in limits and their forwarded header is ignored. Pass the address
 * the listener verified to give the peer its own limits; without one, marked peers share them.
 * @public
 */
export function markRemotePeerSocket(
  socket: NodeNet.Socket,
  peer: { readonly address?: string } = {},
): void {
  const address = normalizeIpAddress(peer.address);
  remotePeerSockets.set(socket, {
    address: address !== undefined && NodeNet.isIP(address) !== 0 ? address : undefined,
  });
}

const remotePeerOf = (source: unknown) => {
  const socket =
    source && typeof source === "object" ? (source as { readonly socket?: unknown }).socket : null;
  return socket && typeof socket === "object" ? remotePeerSockets.get(socket) : undefined;
};

// A loopback peer is a local reverse proxy (Tailscale Serve); trust only the entry it appended.
function resolveClientIpAddress(request: HttpServerRequest.HttpServerRequest): string | undefined {
  const peer = readRemoteAddressFromSource(request.source);
  const remotePeer = remotePeerOf(request.source);
  if (remotePeer !== undefined) {
    return remotePeer.address ?? peer;
  }
  if (!peer || !isLoopbackIpAddress(peer)) {
    return peer;
  }
  // An IPv6 zone can be any text of any length, so drop it: the address is stored and keys limits.
  const forwarded = normalizeIpAddress(request.headers["x-forwarded-for"]?.split(",").at(-1))
    ?.split("%")[0]
    ?.toLowerCase();
  return forwarded && NodeNet.isIP(forwarded) !== 0 ? forwarded : peer;
}

/**
 * The client address that keys per-address limits. `local` is a loopback peer that sent no
 * forwarded header and that no listener marked remote (`markRemotePeerSocket`), so the request
 * came from this machine rather than through a local proxy or tunnel.
 */
export function resolveAuthClientAddress(request: HttpServerRequest.HttpServerRequest): {
  readonly address: string | undefined;
  readonly local: boolean;
} {
  const peer = readRemoteAddressFromSource(request.source);
  return {
    address: resolveClientIpAddress(request),
    local:
      peer !== undefined &&
      isLoopbackIpAddress(peer) &&
      request.headers["x-forwarded-for"] === undefined &&
      remotePeerOf(request.source) === undefined,
  };
}

export function deriveAuthClientMetadata(input: {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly presented?: AuthClientPresentationMetadata;
}): AuthClientMetadata {
  const userAgent = normalizeNonEmptyString(input.request.headers["user-agent"]);
  // A marked peer with no address of its own would record this machine's loopback, and sessions
  // with a loopback address count as this machine's.
  const remotePeer = remotePeerOf(input.request.source);
  const ipAddress =
    remotePeer !== undefined && remotePeer.address === undefined
      ? undefined
      : resolveClientIpAddress(input.request);
  const os = input.presented?.os ?? inferOs(userAgent);
  const browser = inferBrowser(userAgent);
  return {
    ...(input.presented?.label ? { label: input.presented.label } : {}),
    ...(ipAddress ? { ipAddress } : {}),
    ...(userAgent ? { userAgent } : {}),
    deviceType: input.presented?.deviceType ?? inferDeviceType(userAgent),
    ...(os ? { os } : {}),
    ...(browser ? { browser } : {}),
  };
}
