import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@weave/contracts";
import { hasVisibleUsageWindows, type LimitAccount } from "@weave/shared/usageLimits";

import { providerClients } from "../settings/providerDriverMeta";
import { accountInitials } from "./usageProviders";

/** A sidebar reading goes stale one hour after its window was observed. */
const READING_FRESH_MS = 60 * 60 * 1_000;

/** The one home for usage limit colours: the sidebar rings and the thread details limit rows. */
const WARNING_USED_PERCENT = 80;
const CRITICAL_USED_PERCENT = 90;

export type SidebarLimitLevel = "ok" | "warning" | "critical";

export interface SidebarLimitReading {
  readonly window: ServerProviderUsageWindow;
  readonly usedPercent: number;
  readonly level: SidebarLimitLevel;
  readonly observedAt: number;
  readonly staleAt: number;
}

export function limitLevel(usedPercent: number): SidebarLimitLevel {
  if (usedPercent >= CRITICAL_USED_PERCENT) return "critical";
  if (usedPercent >= WARNING_USED_PERCENT) return "warning";
  return "ok";
}

/**
 * The window closest to its cap. Account-wide windows win over windows scoped to some models, so a
 * spent quota on a rarely used model does not paint the whole account red.
 */
export function sidebarLimitReading(limits: ServerProviderUsageLimits): SidebarLimitReading | null {
  if (!hasVisibleUsageWindows(limits)) return null;
  const general = limits.windows.filter(
    (window) => !window.modelIds?.length && !window.providerIds?.length,
  );
  const candidates = general.length > 0 ? general : limits.windows;
  const window = candidates.reduce<ServerProviderUsageWindow | undefined>(
    (tightest, next) => (!tightest || next.usedPercent > tightest.usedPercent ? next : tightest),
    undefined,
  );
  if (!window) return null;
  const observedAt = Date.parse(window.observedAt ?? limits.checkedAt);
  if (!Number.isFinite(observedAt)) return null;
  const usedPercent = Math.round(Math.max(0, Math.min(100, window.usedPercent)));
  return {
    window,
    usedPercent,
    level: limitLevel(usedPercent),
    observedAt,
    // A failed refresh that keeps the last reading should also mark it stale; the limits contract
    // does not report one yet.
    staleAt: observedAt + READING_FRESH_MS,
  };
}

export function limitAccountLabel(account: LimitAccount): string {
  const provider =
    account.displayName ?? providerClients.get(account.driver)?.label ?? account.driver;
  return account.email ? `${provider} (${accountInitials(account.email)})` : provider;
}

/** `null` means the user never chose, so every account shows, as the per-account circles did. */
export type SidebarUsagePins = { readonly pinned: ReadonlyArray<string> } | null;

export function isPinned(pins: SidebarUsagePins, key: string): boolean {
  return pins === null || pins.pinned.includes(key);
}

/** The first choice fixes the default set, so later accounts are added only when pinned. */
export function togglePin(
  pins: SidebarUsagePins,
  key: string,
  accounts: ReadonlyArray<LimitAccount>,
): NonNullable<SidebarUsagePins> {
  const current = pins?.pinned ?? accounts.map((account) => account.key);
  return {
    pinned: current.includes(key) ? current.filter((pinned) => pinned !== key) : [...current, key],
  };
}
