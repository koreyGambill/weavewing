import {
  ProviderDriverKind,
  PROVIDER_DISPLAY_NAMES,
  type OrchestrationV2CacheOutcome,
  type ScopedThreadRef,
} from "@weave/contracts";
import { randomThreadGlyphPair } from "@weave/client-runtime/thread-glyphs";

const CACHE_FIGHT_DURATION_MS = 3_400;
const CACHE_FIGHT_FINISH_MS = 3_800;
const LONG_IDLE_MS = 50 * 60_000;

function duration(ms: number): string {
  if (ms < 60_000) return `${Math.max(1, Math.floor(ms / 1_000))}s`;
  return `${Math.floor(ms / 60_000)}m`;
}

/** Picks which rounds merit an overlay and describes the first request's result. */
export function cacheFightPresentation(outcome: OrchestrationV2CacheOutcome) {
  const userWon = outcome.cachedShare >= 0.5;
  const justInTime =
    userWon && !outcome.providerThreadChanged && (outcome.idleMs ?? 0) >= LONG_IDLE_MS;
  if (userWon && !justInTime && !outcome.firstTurn) return null;

  const provider =
    PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make(outcome.provider)] ?? outcome.provider;
  const percent = Math.min(userWon ? 100 : 49, Math.round(outcome.cachedShare * 100));
  const score = `${percent}% cached on the first request`;
  const remaining = outcome.msBeforeExpiry;
  const missed = {
    expired: "cache expired",
    model_switched: "model switched",
    compacted: "compacted",
  };
  const reason = userWon
    ? justInTime && remaining !== undefined && remaining > 0
      ? `${duration(remaining)} before expiry`
      : null
    : outcome.missReason === "expired" && remaining !== undefined && remaining < 0
      ? `cache expired ${duration(-remaining)} before the request`
      : outcome.missReason !== undefined
        ? missed[outcome.missReason]
        : outcome.firstTurn
          ? "new conversation"
          : "cache miss";
  return {
    userWon,
    provider,
    title: justInTime
      ? "Just in time!"
      : userWon
        ? "You win the cache"
        : `${provider} takes the cache`,
    detail: reason === null ? score : `${score} · ${reason}`,
  };
}

type CacheFightPresentation = NonNullable<ReturnType<typeof cacheFightPresentation>>;
/** A round to present, with the thread whose turn started it when one did. */
type CacheFightRequest = CacheFightPresentation & { readonly thread?: ScopedThreadRef };
type CacheFight = CacheFightRequest & {
  readonly sequence: number;
  readonly fighters: ReturnType<typeof randomThreadGlyphPair>;
  readonly fightMs: number;
  readonly finishMs: number;
  readonly confirming: boolean;
};

let current: CacheFight | null = null;
let sequence = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let deadline = 0;
let remainingMs = 0;
const queued: CacheFightRequest[] = [];
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Clears the current fight and its queue when the feature is turned off. */
export function dismissCacheFight() {
  clearTimeout(timer);
  queued.length = 0;
  if (current === null) return;
  current = null;
  emit();
}

/** Ends this round and plays the next one if a fight is waiting. */
export function closeCacheFight() {
  if (current === null) return;
  clearTimeout(timer);
  current = null;
  const next = queued.shift();
  if (next === undefined) emit();
  else showCacheFight(next);
}

function scheduleDismissal(ms: number) {
  deadline = Date.now() + ms;
  timer = setTimeout(closeCacheFight, ms);
}

/** Presents a round after any fight already on screen. */
export function showCacheFight(presentation: CacheFightRequest) {
  if (current !== null) {
    queued.push(presentation);
    return;
  }
  current = {
    ...presentation,
    sequence: ++sequence,
    fighters: randomThreadGlyphPair(),
    fightMs: CACHE_FIGHT_DURATION_MS,
    finishMs: CACHE_FIGHT_FINISH_MS,
    confirming: false,
  };
  scheduleDismissal(CACHE_FIGHT_DURATION_MS + CACHE_FIGHT_FINISH_MS);
  emit();
}

/** Holds the current fight on screen until the user answers the inline confirmation. */
export function confirmCacheFightDismissal() {
  if (current === null || current.confirming) return;
  clearTimeout(timer);
  remainingMs = Math.max(0, deadline - Date.now());
  current = { ...current, confirming: true };
  emit();
}

/** Closes the confirmation and restores the remainder of the original display time. */
export function keepCacheFight() {
  if (current === null || !current.confirming) return;
  current = { ...current, confirming: false };
  scheduleDismissal(remainingMs);
  emit();
}

/** Reads the current animation for the overlay's external store subscription. */
export const readCacheFight = () => current;

/** Subscribes the overlay to animation starts and dismissals. */
export function subscribeCacheFight(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
