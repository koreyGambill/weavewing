import type { ProviderInstanceId } from "@t3tools/contracts";
import type { FollowUpBehavior, ProviderFollowUpBehavior } from "@t3tools/contracts/settings";

export type ComposerDispatchMode = "auto" | "queue" | "steer" | "restart";
export type ActiveTurnComposerAction = Exclude<ComposerDispatchMode, "auto">;

export interface FollowUpProviderEntry {
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly supportsActiveSteering: boolean | undefined;
}

/**
 * Resolves the active-turn follow-up action for a provider from the user's default
 * and per-provider overrides. `"auto"` steers when the provider accepts mid-turn steering
 * without interrupting, and queues when steering would interrupt and restart the turn.
 */
export function resolveFollowUpBehavior(input: {
  readonly defaultBehavior: FollowUpBehavior;
  readonly byProvider?: Readonly<Record<string, ProviderFollowUpBehavior>> | undefined;
  readonly providerInstanceId?: string | null | undefined;
  readonly supportsActiveSteering?: boolean | undefined;
}): ProviderFollowUpBehavior {
  if (input.providerInstanceId) {
    const override = input.byProvider?.[input.providerInstanceId];
    if (override === "queue" || override === "steer") return override;
  }
  if (input.defaultBehavior === "queue" || input.defaultBehavior === "steer") {
    return input.defaultBehavior;
  }
  return input.supportsActiveSteering === false ? "queue" : "steer";
}

/** Deduplicates enabled providers (plus any saved overrides) across environments for Follow-up Settings. */
export function collectFollowUpProviders(input: {
  readonly providers: Iterable<{
    readonly instanceId: ProviderInstanceId;
    readonly displayName?: string | undefined;
    readonly enabled: boolean;
    readonly supportsActiveSteering?: boolean | undefined;
  }>;
  readonly overrides: Readonly<Record<string, ProviderFollowUpBehavior>> | undefined;
}): ReadonlyArray<FollowUpProviderEntry> {
  const byId = new Map<
    ProviderInstanceId,
    { displayName: string; enabled: boolean; supportsActiveSteering: boolean | undefined }
  >();
  for (const provider of input.providers) {
    const existing = byId.get(provider.instanceId);
    const displayName = provider.displayName ?? provider.instanceId;
    if (existing === undefined) {
      byId.set(provider.instanceId, {
        displayName,
        enabled: provider.enabled,
        supportsActiveSteering: provider.supportsActiveSteering,
      });
    } else {
      existing.enabled = existing.enabled || provider.enabled;
      if (existing.supportsActiveSteering === undefined) {
        existing.supportsActiveSteering = provider.supportsActiveSteering;
      }
    }
  }
  const entries: FollowUpProviderEntry[] = [];
  for (const [instanceId, entry] of byId) {
    if (!entry.enabled && input.overrides?.[instanceId] === undefined) continue;
    entries.push({
      instanceId,
      displayName: entry.displayName,
      supportsActiveSteering: entry.supportsActiveSteering,
    });
  }
  if (input.overrides) {
    for (const instanceId of Object.keys(input.overrides)) {
      const id = instanceId as ProviderInstanceId;
      if (!byId.has(id)) {
        entries.push({ instanceId: id, displayName: id, supportsActiveSteering: undefined });
      }
    }
  }
  return entries;
}

export function resolveComposerDispatchMode(input: {
  readonly running: boolean;
  readonly alternateModifier: boolean;
  readonly activeTurnDefault?: ActiveTurnComposerAction;
  /** False while the active turn cannot take steering input, such as an explicit /compact. */
  readonly canSteer?: boolean;
}): ComposerDispatchMode {
  if (!input.running) return "auto";
  if (input.canSteer === false) return "queue";
  const defaultAction = input.activeTurnDefault ?? "steer";
  if (input.alternateModifier) return defaultAction === "queue" ? "steer" : "queue";
  return defaultAction;
}

// Automatic compaction takes steers only where the provider says a steer leaves it running.
export function compactionBlocksSteering(input: {
  readonly compactCommandIsActive: boolean;
  readonly compactionRunning: boolean;
  readonly steersDuringCompaction: boolean;
  readonly run: { readonly userMessageId: string } | undefined;
  readonly messages:
    | ReadonlyArray<{
        readonly id: string;
        readonly text: string;
        readonly attachments?: ReadonlyArray<unknown>;
      }>
    | undefined;
}): boolean {
  if (input.compactCommandIsActive) return true;
  if (!input.compactionRunning) return false;
  if (!input.steersDuringCompaction) return true;
  if (input.run === undefined) return false;
  const message = input.messages?.find((message) => message.id === input.run?.userMessageId);
  return (
    (message?.attachments?.length ?? 0) === 0 &&
    /^\/compact(?:\s|$)/i.test(message?.text.trim() ?? "")
  );
}

export function alternateComposerDispatchAction(
  activeTurnDefault?: ActiveTurnComposerAction,
): ActiveTurnComposerAction {
  return resolveComposerDispatchMode({
    running: true,
    alternateModifier: true,
    ...(activeTurnDefault === undefined ? {} : { activeTurnDefault }),
  }) as ActiveTurnComposerAction;
}
