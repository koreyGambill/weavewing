import {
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

export function isStatusEnvironmentReadable(environment: StatusEnvironment): boolean {
  return environment.supported && environment.permitted;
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
}

export function statusSourceEditDraft(source: Pick<StatusSource, "config">): StatusSourceEditDraft {
  return {
    name: source.config.name,
    intervalSeconds: String(source.config.intervalSeconds),
    timeoutSeconds: String(source.config.timeoutSeconds),
  };
}

export type StatusSourceEditResult =
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "unchanged" }
  | { readonly kind: "save"; readonly input: StatusSourceUpsertInput };

const isName = Schema.is(StatusSourceConfig.fields.name);
const isInterval = Schema.is(StatusSourceIntervalSeconds);
const isTimeout = Schema.is(StatusSourceTimeoutSeconds);
const isStatusSourcesError = Schema.is(StatusSourcesError);

function wholeNumber(text: string): number | null {
  return /^\d+$/.test(text.trim()) ? Number(text.trim()) : null;
}

/**
 * The upsert that applies `draft` to `source`. It names the source's current kind and icon because
 * the payload requires them, and leaves out unchanged timings, the target, headers and sharing, so
 * the server keeps what it stores, including credentials this client never sees.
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
  const editedName = draft.name.trim();
  const name = editedName === startingConfig.name ? config.name : editedName;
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
  if (name === config.name && Object.keys(timing).length === 0) return { kind: "unchanged" };
  return {
    kind: "save",
    input: { id: config.id, name, kind: config.kind, icon: config.icon, ...timing },
  };
}

export function statusSourceSaveErrorMessage(error: unknown): string {
  if (isStatusSourcesError(error) && error.operation === "source-not-found")
    return "This source was removed on the server.";
  return error instanceof Error && error.message ? error.message : "Could not save the source.";
}
