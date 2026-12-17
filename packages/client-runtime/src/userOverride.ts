import {
  decisionScopeLabel,
  EnvironmentAuthorizationError,
  type DecisionScope,
  type ThreadId,
  type ThreadRecordAddRequest,
  type ThreadRecordAppliedEntry,
  ThreadRecordError,
  type ThreadRecordSteerOutcome,
} from "@weave/contracts";
import * as Schema from "effect/Schema";

import { EnvironmentRpcUnavailableError } from "./rpc/client.ts";
import { decisionScopeKey } from "./decisions.ts";

/** The longest title, override text and "covers" line a record entry holds. */
export const USER_OVERRIDE_LIMITS = { label: 120, text: 4_000, appliesTo: 160 } as const;

export const SEND_IMMEDIATELY_LABEL = "Send to affected threads immediately";

/** What sending at once does, shown beside the choice. */
export const SEND_IMMEDIATELY_HELP =
  "Also sends it into the running turns of agents it reaches. They keep working and are not interrupted. Every thread it reaches also gets it on its next turn.";

/** The user's override as the Add override form holds it. */
export interface UserOverrideDraft {
  /** A short title; blank takes the override's first line. */
  readonly label: string;
  readonly text: string;
  readonly appliesTo: string;
  /** When it ends, as an ISO date and time with an offset. */
  readonly until: string;
  readonly scope: DecisionScope;
  /** The thread count the user accepted for a scope wider than the thread. */
  readonly wideningCount: number | undefined;
  readonly sendImmediately: boolean;
}

const singleLine = (text: string) => text.replace(/[\r\n]+/g, " ").trim();

/** A title from an override's first line, cut at a word to fit the record. */
export function overrideLabelFrom(text: string): string {
  const line = text
    .trim()
    .split(/\r\n|\r|\n/, 1)[0]!
    .trim();
  const max = USER_OVERRIDE_LIMITS.label;
  if (line.length <= max) return line;
  const cut = line.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space >= max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * The `threadRecord.add` request for a user's override. `id` stays the same for every attempt at
 * one override, so a retry after a lost reply returns the entry already saved instead of a second.
 */
export function userOverrideAddRequest(
  threadId: ThreadId,
  id: string,
  draft: UserOverrideDraft,
): ThreadRecordAddRequest {
  const label = singleLine(draft.label);
  return {
    threadId,
    id,
    entry: {
      kind: "decision",
      label: label === "" ? overrideLabelFrom(draft.text) : label,
      text: draft.text.trim(),
      appliesTo: singleLine(draft.appliesTo),
      until: draft.until,
    },
    ...(draft.scope.kind === "thread" ? {} : { scope: draft.scope }),
    ...(draft.scope.kind !== "thread" && draft.wideningCount !== undefined
      ? { widening: { threadCount: draft.wideningCount } }
      : {}),
    ...(draft.sendImmediately ? { sendImmediately: true } : {}),
  };
}

const OUTCOME_DETAIL: Record<ThreadRecordSteerOutcome, string> = {
  steered: "Sent into its running turn. The agent keeps working.",
  turn_ended: "Its turn ended first, so it gets this on its next turn.",
  unavailable: "Couldn’t be reached now. It gets this on its next turn.",
  not_permitted:
    "Not sent, because this connection can’t send to it. It gets this on its next turn.",
  failed: "Sending failed. It gets this on its next turn.",
};

/** What became of adding an override, when there is more to say than that it was added. */
export interface UserOverrideAddReport {
  readonly notes: ReadonlyArray<string>;
  readonly threads: ReadonlyArray<{
    readonly threadId: ThreadId;
    readonly outcome: ThreadRecordSteerOutcome;
    readonly detail: string;
  }>;
  /** Something went other than asked: a partial send, or a server that ignored part of it. */
  readonly attention: boolean;
}

const agents = (count: number) => `${count} running ${count === 1 ? "agent" : "agents"}`;

/**
 * What adding the override did beyond saving it: each running thread's immediate send, and any
 * part of the request a server that predates it ignored, such as a wider scope saved for this
 * thread only. Null when it was saved as asked and nothing was sent at once.
 */
export function userOverrideAddReport(
  request: ThreadRecordAddRequest,
  entry: ThreadRecordAppliedEntry,
): UserOverrideAddReport | null {
  const notes: string[] = [];
  let attention = false;
  const asked = request.scope ?? { kind: "thread" };
  if (decisionScopeKey(entry.scope ?? { kind: "thread" }) !== decisionScopeKey(asked)) {
    attention = true;
    notes.push(
      `This server saved it for this thread only, not ${decisionScopeLabel(asked)}, because it can’t widen an override as it adds it. Update the server, then end this one and add it again to apply it more widely.`,
    );
  }
  const delivery = entry.immediateDelivery;
  if (request.sendImmediately === true && delivery === undefined) {
    attention = true;
    notes.push(
      "This server can’t send overrides immediately, so nothing was sent now. Threads get it on their next turn.",
    );
  }
  const threads = (delivery?.threads ?? []).map(({ threadId, outcome }) => ({
    threadId,
    outcome,
    detail: OUTCOME_DETAIL[outcome],
  }));
  if (delivery !== undefined) {
    const sent = threads.filter(({ outcome }) => outcome === "steered").length;
    if (threads.length === 0)
      notes.push(
        "No agent it reaches was running, so nothing was sent now. Threads get it on their next turn.",
      );
    else if (sent === threads.length)
      notes.push(
        `Sent to ${agents(sent)} without stopping them. They also get it on their next turn.`,
      );
    else {
      attention = true;
      notes.push(
        sent === 0
          ? `Couldn’t send it to any of ${agents(threads.length)} now. Every thread it reaches gets it on its next turn.`
          : `Sent to ${sent} of ${agents(threads.length)} without stopping them. Every thread it reaches also gets it on its next turn.`,
      );
    }
  }
  return notes.length === 0 ? null : { notes, threads, attention };
}

const isThreadRecordError = Schema.is(ThreadRecordError);

const isRefusal = Schema.is(
  Schema.Union([EnvironmentAuthorizationError, EnvironmentRpcUnavailableError]),
);

/** Keep the cause of a refused write. A lost reply may require retrying with the same entry id. */
export function userOverrideAddFailure(error: unknown): {
  readonly uncertain: boolean;
  readonly message?: string;
} {
  if (isRefusal(error) || Schema.isSchemaError(error)) return { uncertain: false };
  if (isThreadRecordError(error))
    return error.code === "conflict"
      ? {
          uncertain: false,
          message:
            "An earlier attempt already added this override with other wording. Check In force before adding it again.",
        }
      : { uncertain: false };
  return {
    uncertain: true,
    message:
      "The connection failed before the server answered, so the override may already be added. Trying again won’t add it twice.",
  };
}
