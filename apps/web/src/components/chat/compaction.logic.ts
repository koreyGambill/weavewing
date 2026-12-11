import type {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnContextBreakdown,
} from "@weave/contracts";
import {
  resolveSelectableProviderInstanceEntry,
  type ProviderInstanceEntry,
} from "../../providerInstances";

function providerSupportsManualCompaction(
  provider: ProviderInstanceEntry | null | undefined,
): boolean {
  return provider?.snapshot.slashCommands.some((command) => command.name === "compact") ?? false;
}

export function hasAvailableCompactionProvider(input: {
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly driverKind: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId | null;
  readonly lockedInstanceId: ProviderInstanceId | null;
}): boolean {
  const driverProviders = input.providers.filter(
    (provider) => provider.driverKind === input.driverKind,
  );
  const lockedContinuationGroupKey = input.lockedInstanceId
    ? driverProviders.find((provider) => provider.instanceId === input.lockedInstanceId)
        ?.continuationGroupKey
    : undefined;
  const compatibleProviders = lockedContinuationGroupKey
    ? driverProviders.filter(
        (provider) => provider.continuationGroupKey === lockedContinuationGroupKey,
      )
    : driverProviders;

  return providerSupportsManualCompaction(
    resolveSelectableProviderInstanceEntry(compatibleProviders, input.instanceId ?? undefined),
  );
}

/**
 * When the thread compacts, as far as Weave knows: Claude's own measurement first, then a
 * threshold from Settings. Otherwise the provider decides, and Weave says it doesn't know.
 */
export function formatContextWindowCompactionMessage(
  autoCompactThreshold?: number | null,
  measured?: Pick<
    ProviderTurnContextBreakdown,
    "autoCompactThreshold" | "autoCompactEnabled"
  > | null,
): string {
  if (measured?.autoCompactThreshold !== undefined) {
    return `Claude compacts this thread itself at about ${measured.autoCompactThreshold.toLocaleString("en-US")} tokens.`;
  }
  if (measured?.autoCompactEnabled === false) {
    return "Claude won't compact this thread on its own.";
  }
  if (typeof autoCompactThreshold === "number" && autoCompactThreshold > 0) {
    return `Compacts automatically at about ${autoCompactThreshold.toLocaleString("en-US")} tokens.`;
  }
  return "The provider decides when to compact. Weave doesn't know the point unless one is set in Settings.";
}
