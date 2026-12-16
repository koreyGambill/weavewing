import {
  type Decision,
  decisionScopeLabel,
  decisionScopeWidens,
  type DecisionExpiry,
  type DecisionScope,
  type DecisionScopeOption,
  type DecisionState,
  type ThreadRecordEntry,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";

/**
 * The decision that now stands for `decision`: it follows `replacedBy` through `decisions` to the
 * newest replacement listed there, so a card can keep offering the current wording after edits.
 * A replacement missing from `decisions` ends the walk, and a repeated id stops a cycle.
 */
export function currentDecision(decision: Decision, decisions: ReadonlyArray<Decision>): Decision {
  const seen = new Set([decision.id]);
  let current = decision;
  while (current.state === "replaced" && current.replacedBy !== undefined) {
    const nextId = current.replacedBy;
    const next = decisions.find(({ id }) => id === nextId);
    if (next === undefined || seen.has(next.id)) return current;
    seen.add(next.id);
    current = next;
  }
  return current;
}

/**
 * Whether guidance is an override: a temporary exception that ends on its own date. A decision or
 * record entry with no end is permanent guidance, not an override.
 */
export function isOverride(
  guidance: Pick<Decision, "expiry"> | Pick<ThreadRecordEntry, "until">,
): boolean {
  return "expiry" in guidance ? guidance.expiry.kind === "date" : guidance.until !== undefined;
}

export const DECISION_STATE_LABEL: Record<DecisionState, string> = {
  awaiting: "Awaiting your confirmation",
  confirmed: "Confirmed",
  replaced: "Replaced",
  expired: "Expired",
  discarded: "Discarded",
  withdrawn: "Withdrawn",
};

/** A scope's key in the Applies to menu. */
export function decisionScopeKey(scope: DecisionScope): string {
  switch (scope.kind) {
    case "project":
      return `project:${scope.projectId}`;
    default:
      return scope.kind;
  }
}

export function decisionScopeOptionLabel(option: DecisionScopeOption): string {
  return `${decisionScopeLabel(option.scope)} · ${option.threadCount} ${option.threadCount === 1 ? "thread" : "threads"}`;
}

/**
 * The question asked before a wider scope applies, or null when the scope does not widen. It
 * counts the threads that start receiving the decision; a wider scope also reaches threads
 * created later.
 */
export function decisionWidenWarning(
  current: DecisionScopeOption | undefined,
  next: DecisionScopeOption,
): string | null {
  if (current !== undefined && !decisionScopeWidens(current.scope, next.scope)) return null;
  const more = next.threadCount - (current?.threadCount ?? 1);
  const reach =
    more > 0
      ? `${more} more ${more === 1 ? "thread" : "threads"}, and threads created later, will receive this`
      : "Other threads, including ones created later, will receive this";
  return `${reach} once you confirm it. Widen anyway?`;
}

/**
 * The warning shown while the chosen scope reaches less far than the decision it replaces, which
 * stops applying wherever the new one does not reach; null otherwise.
 */
export function decisionNarrowWarning(
  chosen: DecisionScope,
  replaced: Decision | undefined,
): string | null {
  if (replaced === undefined || !decisionScopeWidens(chosen, replaced.scope)) return null;
  return `This replaces ${replaced.id}, which applies to ${decisionScopeLabel(replaced.scope)}. Confirmed for ${decisionScopeLabel(chosen)}, it stops ${replaced.id} everywhere else.`;
}

export const DECISION_EXPIRY_CHOICES = ["replaced", "week", "month", "quarter"] as const;
export type DecisionExpiryChoice = (typeof DECISION_EXPIRY_CHOICES)[number] | "date";

export const DECISION_EXPIRY_LABEL: Record<DecisionExpiryChoice, string> = {
  replaced: "Until replaced",
  week: "For a week",
  month: "For a month",
  quarter: "For three months",
  date: "Until the agent's date",
};

const DAYS: Record<Exclude<DecisionExpiryChoice, "replaced" | "date">, number> = {
  week: 7,
  month: 30,
  quarter: 91,
};

/** The expiry a preset sets, counted from `nowMs`. */
export function decisionExpiryFromChoice(
  choice: Exclude<DecisionExpiryChoice, "date">,
  nowMs: number,
): DecisionExpiry {
  if (choice === "replaced") return { kind: "replaced" };
  return {
    kind: "date",
    at: DateTime.formatIso(DateTime.makeUnsafe(nowMs + DAYS[choice] * 86_400_000)),
  };
}

export function decisionExpiryLabel(expiry: DecisionExpiry): string {
  return expiry.kind === "replaced"
    ? "until replaced"
    : // A date in the reader's own locale; DateTime has no locale-aware date style.
      // @effect-diagnostics-next-line globalDate:off
      `until ${new Date(expiry.at).toLocaleDateString(undefined, { dateStyle: "medium" })}`;
}
