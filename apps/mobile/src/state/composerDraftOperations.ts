import { foregroundHandoffEndedAt } from "../lib/foreground-handoff";

const STALLED_MS = 30_000;

const operationsByDraftKey = new Map<string, Set<AbortController>>();
const startedAt = new WeakMap<AbortController, number>();

/**
 * Async work that writes into one draft (a context import, a picker) starts
 * here. Whoever discards that draft or moves the composer off it aborts the
 * work, so a late result never lands in a draft the user has left.
 */
export function startComposerDraftOperation(draftKey: string): {
  readonly signal: AbortSignal;
  readonly finish: () => void;
} {
  const controller = new AbortController();
  const operations = operationsByDraftKey.get(draftKey) ?? new Set();
  operations.add(controller);
  startedAt.set(controller, Date.now());
  operationsByDraftKey.set(draftKey, operations);
  return {
    signal: controller.signal,
    finish: () => {
      operations.delete(controller);
      if (operations.size === 0 && operationsByDraftKey.get(draftKey) === operations) {
        operationsByDraftKey.delete(draftKey);
      }
    },
  };
}

export const hasComposerDraftOperations = (draftKey: string): boolean =>
  operationsByDraftKey.has(draftKey);

/**
 * Whether work for the draft can still finish. Without a result after 30 seconds it counts as
 * failed, so that nobody waits for it; time spent in a picker is the user's and does not count.
 */
export const areComposerDraftOperationsMoving = (draftKey: string): boolean =>
  [...(operationsByDraftKey.get(draftKey) ?? [])].some(
    (controller) =>
      Date.now() - Math.max(startedAt.get(controller) ?? 0, foregroundHandoffEndedAt()) <
      STALLED_MS,
  );

export function abortComposerDraftOperations(draftKey: string): void {
  const operations = operationsByDraftKey.get(draftKey);
  if (!operations) return;
  operationsByDraftKey.delete(draftKey);
  for (const controller of operations) controller.abort();
}

export function abortComposerDraftOperationsWhere(matches: (draftKey: string) => boolean): void {
  // Deleting the current entry while iterating a Map is safe.
  for (const draftKey of operationsByDraftKey.keys()) {
    if (matches(draftKey)) abortComposerDraftOperations(draftKey);
  }
}
