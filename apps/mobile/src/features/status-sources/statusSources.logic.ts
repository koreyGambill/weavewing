import {
  EnvironmentAuthorizationError,
  StatusSourceConfig,
  StatusSourceIntervalSeconds,
  StatusSourceTimeoutSeconds,
  type EnvironmentId,
  type StatusItem,
  type StatusSource,
  StatusSourcesError,
  type StatusSourceKind,
  type StatusSourceUpsertInput,
  type StatusState,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { relativeTime } from "../../lib/time";

export interface StatusStatePresentation {
  readonly label: string;
  readonly textClassName: string;
  readonly tintColorClassName: string;
  readonly symbol: AppSymbolName;
}

const STATE_PRESENTATION: Record<StatusState, StatusStatePresentation> = {
  ok: {
    label: "Passing",
    textClassName: "text-adaptive-emerald-700-300",
    tintColorClassName: "accent-adaptive-emerald-600-400",
    symbol: "checkmark.circle.fill",
  },
  warn: {
    label: "Warning",
    textClassName: "text-warning-foreground",
    tintColorClassName: "accent-warning-foreground",
    symbol: "exclamationmark.triangle",
  },
  fail: {
    label: "Failing",
    textClassName: "text-danger-foreground",
    tintColorClassName: "accent-danger-foreground",
    symbol: "xmark.circle.fill",
  },
  unknown: {
    label: "Not run",
    textClassName: "text-foreground-muted",
    tintColorClassName: "accent-foreground-muted",
    symbol: "clock",
  },
};

export function statusStatePresentation(state: StatusState): StatusStatePresentation {
  return STATE_PRESENTATION[state];
}

const DISABLED_PRESENTATION: StatusStatePresentation = {
  label: "Disabled",
  textClassName: "text-foreground-muted",
  tintColorClassName: "accent-foreground-muted",
  symbol: "circle.dashed",
};

/** Status payloads mark a check that is switched off as unknown with the detail "disabled". */
export function isStatusItemDisabled(item: Pick<StatusItem, "state" | "detail">): boolean {
  return item.state === "unknown" && item.detail?.trim().toLowerCase() === "disabled";
}

export function statusItemPresentation(
  item: Pick<StatusItem, "state" | "detail">,
): StatusStatePresentation {
  return isStatusItemDisabled(item) ? DISABLED_PRESENTATION : statusStatePresentation(item.state);
}

export type StatusEnvironmentResult =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "loaded"; readonly sources: ReadonlyArray<StatusSource> };

export function statusEnvironmentResult(
  result: AsyncResult.AsyncResult<ReadonlyArray<StatusSource>, unknown>,
): StatusEnvironmentResult {
  if (AsyncResult.isFailure(result)) {
    const error = Cause.squash(result.cause);
    return {
      kind: "failed",
      message: error instanceof Error && error.message ? error.message : "Could not load checks.",
    };
  }
  if (AsyncResult.isSuccess(result)) return { kind: "loaded", sources: result.value };
  return { kind: "loading" };
}

export interface StatusEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** The server reports status sources. */
  readonly supported: boolean;
  /** This client's session may read the server's status. */
  readonly permitted: boolean;
}

export function isStatusEnvironmentReadable(
  environment: Pick<StatusEnvironment, "supported" | "permitted">,
): boolean {
  return environment.supported && environment.permitted;
}

/** What a status source change needs to know about its environment as of now. */
export interface StatusSourceHostState extends Pick<StatusEnvironment, "supported" | "permitted"> {
  readonly connected: boolean;
}

export function statusSourceHostReady(host: StatusSourceHostState): boolean {
  return host.connected && isStatusEnvironmentReadable(host);
}

/**
 * The environment's own source with `sourceId` in its live list, or null once the host cannot
 * take the change or the row is gone, unloaded or only a mirrored copy.
 */
export function removableStatusSource(
  host: StatusSourceHostState,
  result: AsyncResult.AsyncResult<ReadonlyArray<StatusSource>, unknown>,
  sourceId: string,
): StatusSource | null {
  if (!statusSourceHostReady(host) || !AsyncResult.isSuccess(result)) return null;
  const source = result.value.find((candidate) => candidate.config.id === sourceId);
  return source && isStatusSourceEditable(source) ? source : null;
}

export interface StatusEnvironmentGroup {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly result: StatusEnvironmentResult;
}

export type StatusScreenView =
  | { readonly kind: "no-environments" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "no-access" }
  | { readonly kind: "no-sources" }
  | {
      readonly kind: "groups";
      readonly showEnvironmentHeaders: boolean;
      readonly groups: ReadonlyArray<StatusEnvironmentGroup>;
    };

/**
 * What the Status page shows for the environments in the Settings scope. `results` holds one
 * entry per readable environment, in the same order.
 */
export function statusScreenView(
  environments: ReadonlyArray<StatusEnvironment>,
  results: ReadonlyArray<StatusEnvironmentResult>,
): StatusScreenView {
  if (environments.length === 0) return { kind: "no-environments" };
  const readable = environments.filter(isStatusEnvironmentReadable);
  if (readable.length === 0) {
    return environments.some((environment) => environment.supported)
      ? { kind: "no-access" }
      : { kind: "unsupported" };
  }
  const groups = readable.map((environment, index) => ({
    environmentId: environment.environmentId,
    label: environment.label,
    result: results[index] ?? { kind: "loading" as const },
  }));
  if (groups.every(({ result }) => result.kind === "loaded" && result.sources.length === 0)) {
    return { kind: "no-sources" };
  }
  return { kind: "groups", showEnvironmentHeaders: groups.length > 1, groups };
}

/**
 * The source's state, with how long it has held when the server saw it change, such as
 * "Failing for 5m".
 */
export function statusSourceStateText(
  source: Pick<StatusSource, "latest" | "lastTransition">,
  nowMs: number,
): string {
  const label = statusStatePresentation(source.latest.state).label;
  const transition = source.lastTransition;
  return transition && transition.to === source.latest.state
    ? `${label} for ${relativeTime(transition.at, nowMs)}`
    : label;
}

/** A source this environment runs itself; a copy mirrored from a linked environment is read-only. */
export function isStatusSourceEditable(source: Pick<StatusSource, "origin">): boolean {
  return source.origin === undefined;
}

/** Webhook sources wait to be pushed to, so they have no interval or timeout. */
export function statusSourcePolls(kind: StatusSourceKind): boolean {
  return kind !== "webhook";
}

/**
 * The environment's own source with `sourceId`, or null once it is gone, still loading, or only
 * a mirrored copy. `groups` are the groups the page currently shows.
 */
export function findEditableStatusSource(
  groups: ReadonlyArray<StatusEnvironmentGroup>,
  environmentId: EnvironmentId,
  sourceId: string,
): StatusSource | null {
  const group = groups.find((candidate) => candidate.environmentId === environmentId);
  if (group?.result.kind !== "loaded") return null;
  const source = group.result.sources.find((candidate) => candidate.config.id === sourceId);
  return source && isStatusSourceEditable(source) ? source : null;
}

export interface StatusSourceEditDraft {
  readonly name: string;
  readonly intervalSeconds: string;
  readonly timeoutSeconds: string;
  /** A replacement URL; blank keeps the one the server stores. */
  readonly target: string;
  /** A replacement header map as JSON; blank keeps the saved headers and `{}` clears them. */
  readonly headers: string;
}

/**
 * The form for editing `source`. The URL and headers start blank because the client only sees the
 * public origin, never the stored URL or headers.
 */
export function statusSourceEditDraft(source: Pick<StatusSource, "config">): StatusSourceEditDraft {
  return {
    name: source.config.name,
    intervalSeconds: String(source.config.intervalSeconds),
    timeoutSeconds: String(source.config.timeoutSeconds),
    target: "",
    headers: "",
  };
}

/** Wing status and HTTP health sources probe a URL, so their URL and headers can be replaced. */
export function statusSourceProbesUrl(kind: StatusSourceKind): boolean {
  return kind === "wing-status" || kind === "http-health";
}

const MAX_HEADERS = 32;
const MAX_HEADER_NAME = 200;
const MAX_HEADER_VALUE = 8192;

type HeadersParse =
  | { readonly kind: "valid"; readonly headers: Record<string, string> }
  | { readonly kind: "invalid"; readonly message: string };

/** Parses a header map the way the web editor does and holds it to the server's bounds. */
function parseStatusSourceHeaders(text: string): HeadersParse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    Object.values(parsed).some((value) => typeof value !== "string")
  )
    return { kind: "invalid", message: "Headers must be a JSON object with string values." };
  const headers = parsed as Record<string, string>;
  const entries = Object.entries(headers);
  if (
    entries.length > MAX_HEADERS ||
    entries.some(
      ([name, value]) =>
        name.length > MAX_HEADER_NAME ||
        value.length > MAX_HEADER_VALUE ||
        /[\r\n]/.test(name + value),
    )
  )
    return {
      kind: "invalid",
      message:
        "Use up to 32 headers, with names up to 200 characters, values up to 8192 characters and no line breaks.",
    };
  return { kind: "valid", headers };
}

export type StatusSourceEditResult =
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "unchanged" }
  | { readonly kind: "save"; readonly input: StatusSourceUpsertInput };

const isName = Schema.is(StatusSourceConfig.fields.name);
const isTarget = Schema.is(StatusSourceConfig.fields.target);
const isInterval = Schema.is(StatusSourceIntervalSeconds);
const isTimeout = Schema.is(StatusSourceTimeoutSeconds);
const isStatusSourcesError = Schema.is(StatusSourcesError);
const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);

function wholeNumber(text: string): number | null {
  return /^\d+$/.test(text.trim()) ? Number(text.trim()) : null;
}

/**
 * The upsert that applies `draft` to `source`. It names the source's current kind and icon because
 * the payload requires them, and leaves out unchanged timings, sharing, and a blank URL or headers,
 * so the server keeps what it stores, including credentials this client never sees.
 */
export function statusSourceEditInput(
  source: Pick<StatusSource, "config">,
  draft: StatusSourceEditDraft,
  initial: Pick<StatusSource, "config"> = source,
): StatusSourceEditResult {
  const { config } = source;
  const startingConfig = initial.config;
  if (startingConfig.kind !== config.kind)
    return { kind: "invalid", message: "This source changed type. Reopen it to edit." };
  const name = draft.name === startingConfig.name ? config.name : draft.name.trim();
  if (!isName(name)) return { kind: "invalid", message: "Enter a name of up to 200 characters." };
  let timing: Pick<StatusSourceUpsertInput, "intervalSeconds" | "timeoutSeconds"> = {};
  if (statusSourcePolls(config.kind)) {
    const intervalSeconds = wholeNumber(draft.intervalSeconds);
    if (intervalSeconds === null || !isInterval(intervalSeconds))
      return { kind: "invalid", message: "Use an interval of 30 to 86400 seconds." };
    const timeoutSeconds = wholeNumber(draft.timeoutSeconds);
    if (timeoutSeconds === null || !isTimeout(timeoutSeconds))
      return { kind: "invalid", message: "Use a timeout of 1 to 60 seconds." };
    timing = {
      ...(intervalSeconds === startingConfig.intervalSeconds ||
      intervalSeconds === config.intervalSeconds
        ? {}
        : { intervalSeconds }),
      ...(timeoutSeconds === startingConfig.timeoutSeconds ||
      timeoutSeconds === config.timeoutSeconds
        ? {}
        : { timeoutSeconds }),
    };
  }
  let probe: Pick<StatusSourceUpsertInput, "target" | "headers"> = {};
  if (statusSourceProbesUrl(config.kind)) {
    const target = draft.target.trim();
    if (target && (!isTarget(target) || !parseHttpUrl(target)))
      return {
        kind: "invalid",
        message: "Enter an http or https URL, or leave the URL blank to keep the saved one.",
      };
    let headers: Record<string, string> | undefined;
    if (draft.headers.trim()) {
      const parsed = parseStatusSourceHeaders(draft.headers);
      if (parsed.kind === "invalid") return parsed;
      headers = parsed.headers;
    }
    probe = {
      ...(target ? { target } : {}),
      ...(headers === undefined ? {} : { headers }),
    };
  }
  if (name === config.name && Object.keys(timing).length === 0 && Object.keys(probe).length === 0)
    return { kind: "unchanged" };
  return {
    kind: "save",
    input: { id: config.id, name, kind: config.kind, icon: config.icon, ...timing, ...probe },
  };
}

/** The kinds this client can create; command and webhook sources need the web or desktop app. */
export type StatusSourceAddKind = Extract<StatusSourceKind, "wing-status" | "http-health">;

export interface StatusSourceAddDraft {
  readonly kind: StatusSourceAddKind;
  readonly name: string;
  readonly target: string;
  readonly intervalSeconds: string;
  readonly timeoutSeconds: string;
  readonly shared: boolean;
}

/** The web app's defaults for a new source. */
export function statusSourceAddDraft(): StatusSourceAddDraft {
  return {
    kind: "wing-status",
    name: "",
    target: "",
    intervalSeconds: "60",
    timeoutSeconds: "10",
    shared: true,
  };
}

export type StatusSourceAddResult =
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "save"; readonly input: StatusSourceUpsertInput };

/**
 * The upsert that creates `draft`. The server checks the URL and assigns the ID; this only catches
 * what a person can fix before sending. Sharing is sent only when turned off, as the web app does,
 * and only to an environment that shares sources.
 */
export function statusSourceAddInput(
  draft: StatusSourceAddDraft,
  sharing: boolean,
): StatusSourceAddResult {
  const name = draft.name.trim();
  if (!isName(name)) return { kind: "invalid", message: "Enter a name of up to 200 characters." };
  const target = draft.target.trim();
  if (!isTarget(target) || !parseHttpUrl(target))
    return { kind: "invalid", message: "Enter an http or https URL." };
  const intervalSeconds = wholeNumber(draft.intervalSeconds);
  if (intervalSeconds === null || !isInterval(intervalSeconds))
    return { kind: "invalid", message: "Use an interval of 30 to 86400 seconds." };
  const timeoutSeconds = wholeNumber(draft.timeoutSeconds);
  if (timeoutSeconds === null || !isTimeout(timeoutSeconds))
    return { kind: "invalid", message: "Use a timeout of 1 to 60 seconds." };
  return {
    kind: "save",
    input: {
      name,
      kind: draft.kind,
      icon: "activity",
      target,
      intervalSeconds,
      timeoutSeconds,
      ...(sharing && !draft.shared ? { shared: false } : {}),
    },
  };
}

function parseHttpUrl(text: string): URL | null {
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** Older saved targets can include the full URL. Display only its HTTP(S) origin. */
export function statusSourceTargetOrigin(target: string): string | null {
  const url = parseHttpUrl(target);
  return url ? `${url.origin}/` : null;
}

/**
 * Copy for an add, edit or remove the server refused. It names no URL and repeats no server detail, so
 * it is safe to show and never needs logging.
 */
export function statusSourceChangeErrorMessage(error: unknown, fallback: string): string {
  if (isAuthorizationError(error))
    return "This connection is not allowed to change status checks on this server.";
  if (!isStatusSourcesError(error)) return fallback;
  switch (error.operation) {
    case "source-not-found":
      return "This check was already removed on the server.";
    case "invalid-target":
      return "The server did not accept this URL. Enter an http or https URL.";
    case "invalid-headers":
      return "The server did not accept these headers.";
    case "source-limit":
      return "This server already runs as many status checks as it allows.";
    default:
      return fallback;
  }
}
