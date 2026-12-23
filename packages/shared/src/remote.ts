import * as Schema from "effect/Schema";
import { EnvironmentId, TAILCAT_ADDRESS_PATTERN, TrimmedNonEmptyString } from "@weave/contracts";
import * as Option from "effect/Option";

import { parseUrl } from "./url.ts";

const PAIRING_TOKEN_PARAM = "token";
// A tailcat address is a secret like the token, so it rides in the fragment too.
const PAIRING_TAILCAT_PARAM = "tailcat";
const HOSTED_PAIRING_HOST_PARAM = "host";
const HOSTED_PAIRING_LABEL_PARAM = "label";
const PAIRING_APP_LINK_PARAM = "pairingUrl";
// Links from before the Weave rename use t3code: and keep working.
const APP_LINK_PROTOCOL = /^(?:weave|t3code)(?:-[a-z]+)?:$/;
const SUPPORTED_REMOTE_BACKEND_PROTOCOLS = new Set(["http:", "https:", "ws:", "wss:"]);

/**
 * What every client says when a server refuses a one-time code. The server does not tell a used
 * code from an expired one, so the message names both.
 */
export const PAIRING_CODE_REJECTED_MESSAGE =
  "This code did not work. It was already used, has expired, or was mistyped: each code works once, for a few minutes. Run `weavewing pair` on the computer you are connecting to, or create a link in its Settings, and use the new code.";

const readHashParams = (url: URL): URLSearchParams =>
  new URLSearchParams(url.hash.startsWith("#") ? url.hash.slice(1) : url.hash);

export class RemoteBackendUrlMissingError extends Schema.TaggedError<RemoteBackendUrlMissingError>()(
  "RemoteBackendUrlMissingError",
  {},
) {
  override get message(): string {
    return "Enter a backend URL.";
  }
}

export class RemotePairingUrlInvalidError extends Schema.TaggedError<RemotePairingUrlInvalidError>()(
  "RemotePairingUrlInvalidError",
  {
    cause: Schema.optional(Schema.Defect()),
    protocol: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return "Pairing URL is invalid.";
  }
}

export class RemoteBackendUrlInvalidError extends Schema.TaggedError<RemoteBackendUrlInvalidError>()(
  "RemoteBackendUrlInvalidError",
  {
    source: Schema.Literals(["direct-host", "hosted-pairing-host"]),
    cause: Schema.optional(Schema.Defect()),
    protocol: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return "Backend URL is invalid.";
  }
}

export class RemotePairingTokenMissingError extends Schema.TaggedError<RemotePairingTokenMissingError>()(
  "RemotePairingTokenMissingError",
  { host: Schema.String },
) {
  override get message(): string {
    return "Pairing URL is missing its token.";
  }
}

export class RemotePairingCodeMissingError extends Schema.TaggedError<RemotePairingCodeMissingError>()(
  "RemotePairingCodeMissingError",
  { host: Schema.String },
) {
  override get message(): string {
    return "Enter a pairing code.";
  }
}

export const RemotePairingTargetError = Schema.Union([
  RemoteBackendUrlMissingError,
  RemotePairingUrlInvalidError,
  RemoteBackendUrlInvalidError,
  RemotePairingTokenMissingError,
  RemotePairingCodeMissingError,
]);
export type RemotePairingTargetError = typeof RemotePairingTargetError.Type;

const hasSupportedRemoteBackendProtocol = (url: URL): boolean =>
  SUPPORTED_REMOTE_BACKEND_PROTOCOLS.has(url.protocol);

const normalizeRemoteBaseUrl = (
  rawValue: string,
  source: RemoteBackendUrlInvalidError["source"],
): URL => {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    throw new RemoteBackendUrlMissingError();
  }

  const withoutLeadingSlashes = trimmed.replace(/^\/+/, "");
  const normalizedInput = /^[a-zA-Z][a-zA-Z\d+-]*:\/\//.test(withoutLeadingSlashes)
    ? withoutLeadingSlashes
    : `https://${withoutLeadingSlashes}`;
  let url: URL;
  try {
    url = new URL(normalizedInput);
  } catch (cause) {
    throw new RemoteBackendUrlInvalidError({ source, cause });
  }
  if (!hasSupportedRemoteBackendProtocol(url)) {
    throw new RemoteBackendUrlInvalidError({
      source,
      protocol: url.protocol,
    });
  }
  url.pathname = "/";
  url.search = "";
  url.hash = "";
  return url;
};

const toHttpBaseUrl = (url: URL): string => {
  const next = new URL(url.toString());
  if (next.protocol === "ws:") {
    next.protocol = "http:";
  } else if (next.protocol === "wss:") {
    next.protocol = "https:";
  }
  next.pathname = "/";
  next.search = "";
  next.hash = "";
  return next.toString();
};

const toWsBaseUrl = (url: URL): string => {
  const next = new URL(url.toString());
  if (next.protocol === "http:") {
    next.protocol = "ws:";
  } else if (next.protocol === "https:") {
    next.protocol = "wss:";
  }
  next.pathname = "/";
  next.search = "";
  next.hash = "";
  return next.toString();
};

export interface ResolvedRemotePairingTarget {
  readonly credential: string;
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  /** A Tailcat route carried by the link. A loopback host makes it the only route for pairing. */
  readonly tailcatAddress?: string;
}

export interface HostedPairingRequest {
  readonly host: string;
  readonly token: string;
  readonly label: string;
}

export const getPairingTokenFromUrl = (url: URL): string | null => {
  const hashToken = readHashParams(url).get(PAIRING_TOKEN_PARAM)?.trim() ?? "";
  if (hashToken.length > 0) {
    return hashToken;
  }

  const searchToken = url.searchParams.get(PAIRING_TOKEN_PARAM)?.trim() ?? "";
  return searchToken.length > 0 ? searchToken : null;
};

/** The loopback host tells desktop and iOS onboarding to pair only through Tailcat. */
export function buildTailcatPairingUrl(credential: string, address: string): string {
  return setPairingTokenOnUrl(new URL("http://127.0.0.1/pair"), credential, address).toString();
}

/** Reads a valid Tailcat address from a pairing link fragment. */
export const getPairingTailcatAddressFromUrl = (url: URL): string | null => {
  const address = readHashParams(url).get(PAIRING_TAILCAT_PARAM)?.trim() ?? "";
  return TAILCAT_ADDRESS_PATTERN.test(address) ? address : null;
};

export const stripPairingTokenFromUrl = (url: URL): URL => {
  const next = new URL(url.toString());
  const hashParams = readHashParams(next);
  if (hashParams.has(PAIRING_TOKEN_PARAM) || hashParams.has(PAIRING_TAILCAT_PARAM)) {
    hashParams.delete(PAIRING_TOKEN_PARAM);
    hashParams.delete(PAIRING_TAILCAT_PARAM);
    next.hash = hashParams.toString();
  }
  next.searchParams.delete(PAIRING_TOKEN_PARAM);
  return next;
};

export const setPairingTokenOnUrl = (
  url: URL,
  credential: string,
  tailcatAddress?: string,
): URL => {
  const next = new URL(url.toString());
  next.searchParams.delete(PAIRING_TOKEN_PARAM);
  const hashParams = new URLSearchParams([[PAIRING_TOKEN_PARAM, credential]]);
  if (tailcatAddress !== undefined) hashParams.set(PAIRING_TAILCAT_PARAM, tailcatAddress);
  next.hash = hashParams.toString();
  return next;
};

export const readHostedPairingRequest = (url: URL): HostedPairingRequest | null => {
  const host = url.searchParams.get(HOSTED_PAIRING_HOST_PARAM)?.trim() ?? "";
  const token = getPairingTokenFromUrl(url)?.trim() ?? "";
  const label = url.searchParams.get(HOSTED_PAIRING_LABEL_PARAM)?.trim() ?? "";

  if (!host || !token) {
    return null;
  }

  return {
    host,
    token,
    label,
  };
};

/** Wraps a pairing URL in the `weave://pair` link that desktop opens and mobile scans. */
export const buildPairingAppLink = (pairingUrl: string): string =>
  `weave://pair?${new URLSearchParams([[PAIRING_APP_LINK_PARAM, pairingUrl]])}`;

/** Reads the pairing URL from a `weave://pair` link on any app channel scheme. */
export const readPairingAppLink = (value: string): string | null => {
  const url = parseUrl(value);
  if (!url) return null;
  if (!APP_LINK_PROTOCOL.test(url.protocol) || url.host !== "pair") return null;
  if (url.pathname !== "" && url.pathname !== "/") return null;
  return url.searchParams.get(PAIRING_APP_LINK_PARAM)?.trim() || null;
};

const TrustedPairingInviteEntry = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  origin: TrimmedNonEmptyString,
  credential: TrimmedNonEmptyString,
});
export type TrustedPairingInviteEntry = typeof TrustedPairingInviteEntry.Type;
const TrustedPairingInvite = Schema.Array(TrustedPairingInviteEntry);
const decodeTrustedPairingInvite = Schema.decodeUnknownOption(TrustedPairingInvite);
const MAX_TRUSTED_PAIRING_INVITE_LENGTH = 2200;
const MAX_TRUSTED_PAIRING_LABEL_LENGTH = 64;
// Bidirectional overrides, embeddings, isolates and marks can make a label read as another name.
const LABEL_DIRECTION_CHARACTERS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
const LABEL_CONTROL_CHARACTERS = /\p{Cc}+/gu;
// The braille blank renders as empty space but is neither whitespace nor default-ignorable.
const LABEL_BLANK_CHARACTERS = /[\s\u2800]+/gu;
// Ordinary scripts stack at most a few marks on one base; longer runs paint over nearby text.
const MAX_LABEL_MARKS_PER_BASE = 6;
const LABEL_MARK_RUN = new RegExp(
  `(?:\\p{M}\\p{Default_Ignorable_Code_Point}*){${MAX_LABEL_MARKS_PER_BASE + 1},}`,
  "gu",
);
const LABEL_MARK = /\p{M}/u;
const VISIBLE_LABEL_CHARACTER = /[^\s\p{Default_Ignorable_Code_Point}\p{M}]/u;

const displayInviteLabel = (label: string, host: string): string => {
  const clean = label
    .replace(LABEL_DIRECTION_CHARACTERS, "")
    .replace(LABEL_CONTROL_CHARACTERS, " ")
    .replace(LABEL_BLANK_CHARACTERS, " ")
    .replace(LABEL_MARK_RUN, (run) =>
      Array.from(run)
        .filter((character) => LABEL_MARK.test(character))
        .slice(0, MAX_LABEL_MARKS_PER_BASE)
        .join(""),
    )
    .trim();
  const display = Array.from(clean).slice(0, MAX_TRUSTED_PAIRING_LABEL_LENGTH).join("").trim();
  return VISIBLE_LABEL_CHARACTER.test(display)
    ? display
    : host.slice(0, MAX_TRUSTED_PAIRING_LABEL_LENGTH);
};

export function buildTrustedPairingInvite(
  entries: ReadonlyArray<TrustedPairingInviteEntry>,
): string {
  const value = `weave://pair-computers#${new URLSearchParams({ invite: JSON.stringify(entries) })}`;
  if (readTrustedPairingInvite(value) === null) {
    throw new Error("The pairing invitation does not fit. Try selecting fewer computers.");
  }
  return value;
}

export function readTrustedPairingInvite(
  value: string,
): ReadonlyArray<TrustedPairingInviteEntry> | null {
  if (value.length > MAX_TRUSTED_PAIRING_INVITE_LENGTH) return null;
  const url = parseUrl(value);
  if (
    !url ||
    !APP_LINK_PROTOCOL.test(url.protocol) ||
    url.host !== "pair-computers" ||
    url.username ||
    url.password ||
    url.search ||
    (url.pathname !== "" && url.pathname !== "/")
  ) {
    return null;
  }
  const raw = readHashParams(url).get("invite");
  if (!raw) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return null;
  }
  const entries = Option.getOrNull(decodeTrustedPairingInvite(payload));
  if (entries === null || entries.length < 2) return null;
  const ids = new Set<EnvironmentId>();
  const origins = new Set<string>();
  const accepted: Array<TrustedPairingInviteEntry> = [];
  for (const entry of entries) {
    const address = parseUrl(entry.origin);
    if (
      !address ||
      (address.protocol !== "https:" && address.protocol !== "http:") ||
      address.origin !== entry.origin ||
      ids.has(entry.environmentId) ||
      origins.has(entry.origin)
    ) {
      return null;
    }
    ids.add(entry.environmentId);
    origins.add(entry.origin);
    accepted.push({ ...entry, label: displayInviteLabel(entry.label, address.host) });
  }
  return accepted;
}

export const resolveRemotePairingTarget = (input: {
  readonly pairingUrl?: string;
  readonly host?: string;
  readonly pairingCode?: string;
}): ResolvedRemotePairingTarget => {
  const pairingUrl = input.pairingUrl?.trim() ?? "";
  if (pairingUrl.length > 0) {
    let url: URL;
    try {
      url = new URL(pairingUrl);
    } catch (cause) {
      throw new RemotePairingUrlInvalidError({ cause });
    }
    if (!hasSupportedRemoteBackendProtocol(url)) {
      throw new RemotePairingUrlInvalidError({
        protocol: url.protocol,
      });
    }
    const hostedPairingRequest = readHostedPairingRequest(url);
    if (hostedPairingRequest) {
      const hostedBackendUrl = normalizeRemoteBaseUrl(
        hostedPairingRequest.host,
        "hosted-pairing-host",
      );
      return {
        credential: hostedPairingRequest.token,
        httpBaseUrl: toHttpBaseUrl(hostedBackendUrl),
        wsBaseUrl: toWsBaseUrl(hostedBackendUrl),
      };
    }

    const credential = getPairingTokenFromUrl(url) ?? "";
    if (!credential) {
      throw new RemotePairingTokenMissingError({ host: url.host });
    }
    const tailcatAddress = getPairingTailcatAddressFromUrl(url);
    return {
      credential,
      httpBaseUrl: toHttpBaseUrl(url),
      wsBaseUrl: toWsBaseUrl(url),
      ...(tailcatAddress === null ? {} : { tailcatAddress }),
    };
  }

  const host = input.host?.trim() ?? "";
  const pairingCode = input.pairingCode?.trim() ?? "";
  if (!host) {
    throw new RemoteBackendUrlMissingError();
  }
  const normalizedHost = normalizeRemoteBaseUrl(host, "direct-host");
  if (!pairingCode) {
    throw new RemotePairingCodeMissingError({ host: normalizedHost.host });
  }

  return {
    credential: pairingCode,
    httpBaseUrl: toHttpBaseUrl(normalizedHost),
    wsBaseUrl: toWsBaseUrl(normalizedHost),
  };
};
