import { ACCENT_COLORS } from "@weave/client-runtime/accent-colors";
import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@weave/contracts";
import {
  hasVisibleUsageWindows,
  type LimitAccount,
  paceOf,
  paceRemainingPercent,
} from "@weave/shared/usageLimits";

import { providerClients } from "../settings/providerDriverMeta";
import { accountInitials } from "./usageProviders";

/** A sidebar reading goes stale one hour after its window was observed. */
const READING_FRESH_MS = 60 * 60 * 1_000;

export const SIDEBAR_METER_STYLES = [
  "numbers",
  "bars",
  "cubes",
  "rings",
  "pace-numbers",
  "pace-bar",
  "pace-rings",
] as const;
export type SidebarMeterStyle = (typeof SIDEBAR_METER_STYLES)[number];

/** Whether every usage limit reads as the share used or the share left. */
export const LIMIT_MEASURES = ["used", "left"] as const;
export type LimitMeasure = (typeof LIMIT_MEASURES)[number];

/**
 * From `usedPercent` up, a limit draws in `color`, a name from the accent palette. Below the
 * lowest step it draws in the base colour. The one home for usage limit colours: every sidebar
 * meter style and the thread details limit rows read these steps.
 */
export interface LimitColorStep {
  readonly usedPercent: number;
  readonly color: string;
}

export const DEFAULT_LIMIT_STEPS: ReadonlyArray<LimitColorStep> = [
  { usedPercent: 50, color: "Yellow" },
  { usedPercent: 75, color: "Orange" },
  { usedPercent: 90, color: "Red" },
];
export const MAX_LIMIT_STEPS = 10;

export interface SidebarLimitReading {
  readonly window: ServerProviderUsageWindow;
  readonly usedPercent: number;
  readonly observedAt: number;
  readonly staleAt: number;
}

/** The highest step the percentage has reached, or null below every step. */
export function limitStepFor(
  usedPercent: number,
  steps: ReadonlyArray<LimitColorStep>,
): LimitColorStep | null {
  return steps.reduce<LimitColorStep | null>(
    (reached, step) =>
      usedPercent >= step.usedPercent && (!reached || step.usedPercent >= reached.usedPercent)
        ? step
        : reached,
    null,
  );
}

/** The step's palette colour for both themes, or null when the palette has no such name. */
export function limitStepColor(step: LimitColorStep | null): string | null {
  const accent = step ? ACCENT_COLORS.find((color) => color.name === step.color) : undefined;
  return accent ? `light-dark(${accent.light}, ${accent.dark})` : null;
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

/**
 * The sidebar meter choices. `null`, or no `pinned` list, means the user never chose which accounts
 * show, so every account does. No `order` keeps the accounts' own order, provider icons show
 * unless `showIcons` is false, and no `style` or `steps` means rings coloured by the default steps.
 * No `measure` shows the share left. Colour steps always read the share used, whichever shows.
 */
export type SidebarUsagePins = {
  readonly pinned?: ReadonlyArray<string> | undefined;
  readonly order?: ReadonlyArray<string> | undefined;
  readonly showIcons?: boolean | undefined;
  readonly style?: SidebarMeterStyle | undefined;
  readonly measure?: LimitMeasure | undefined;
  readonly steps?: ReadonlyArray<LimitColorStep> | undefined;
} | null;

export function sidebarMeterStyle(pins: SidebarUsagePins): SidebarMeterStyle {
  return pins?.style ?? "rings";
}

export function limitMeasure(pins: SidebarUsagePins): LimitMeasure {
  return pins?.measure ?? "left";
}

/**
 * A limit's share under the chosen measure, rounded after inverting so every surface shows the same
 * whole number for one reading.
 */
export function limitPercent(usedPercent: number, measure: LimitMeasure): number {
  const used = Math.max(0, Math.min(100, usedPercent));
  return Math.round(measure === "left" ? 100 - used : used);
}

/** Pace styles set the share of the limit against the share of the window, with advice. */
export function isPaceStyle(style: SidebarMeterStyle): boolean {
  return style.startsWith("pace-");
}

/**
 * Speeding up spends spare quota before the window resets; slowing down stretches quota that
 * would otherwise run out first.
 */
export type PaceAdvice = "speedUp" | "steady" | "slowDown";

export interface PaceReading {
  /** The share of the limit, under the chosen measure. */
  readonly usage: number;
  /** The share of the window's time, under the chosen measure: left or elapsed. */
  readonly window: number;
  readonly advice: PaceAdvice;
}

/** The limit against its window, or null when the window has no clock to compare with. */
export function paceReading(
  reading: SidebarLimitReading,
  measure: LimitMeasure,
  now: number,
): PaceReading | null {
  const timeLeft = paceRemainingPercent(reading.window, now);
  const pace = paceOf(reading.window, now);
  if (timeLeft === null || pace === null) return null;
  return {
    usage: limitPercent(reading.window.usedPercent, measure),
    window: paceMarkPercent(timeLeft, measure),
    advice: pace === "ahead" ? "slowDown" : pace === "under" ? "speedUp" : "steady",
  };
}

/** Where the even-pace tick sits, from the share of the window's time left. */
export function paceMarkPercent(timeLeftPercent: number, measure: LimitMeasure): number {
  return measure === "left" ? timeLeftPercent : 100 - timeLeftPercent;
}

export function limitSteps(pins: SidebarUsagePins): ReadonlyArray<LimitColorStep> {
  return pins?.steps ?? DEFAULT_LIMIT_STEPS;
}

/** Adds a step five points above the highest, in a palette colour no step uses yet. */
export function addLimitStep(steps: ReadonlyArray<LimitColorStep>): ReadonlyArray<LimitColorStep> {
  if (steps.length >= MAX_LIMIT_STEPS) return steps;
  const highest = Math.max(0, ...steps.map((step) => step.usedPercent));
  const color =
    ACCENT_COLORS.find((accent) => !steps.some((step) => step.color === accent.name)) ??
    ACCENT_COLORS[0]!;
  return [
    ...steps,
    { usedPercent: steps.length === 0 ? 50 : Math.min(100, highest + 5), color: color.name },
  ];
}

/** Steps from the lowest share used up, so the list reads in order once an edit settles. */
export function sortLimitSteps(
  steps: ReadonlyArray<LimitColorStep>,
): ReadonlyArray<LimitColorStep> {
  return steps.toSorted((left, right) => left.usedPercent - right.usedPercent);
}

export function updateLimitStep(
  steps: ReadonlyArray<LimitColorStep>,
  index: number,
  patch: Partial<LimitColorStep>,
): ReadonlyArray<LimitColorStep> {
  return steps.map((step, at) =>
    at === index
      ? {
          usedPercent: Math.round(
            Math.max(0, Math.min(100, patch.usedPercent ?? step.usedPercent)),
          ),
          color: patch.color ?? step.color,
        }
      : step,
  );
}

export function showsProviderIcons(pins: SidebarUsagePins): boolean {
  return pins?.showIcons !== false;
}

export function isPinned(pins: SidebarUsagePins, key: string): boolean {
  return pins?.pinned === undefined || pins.pinned.includes(key);
}

/** The first choice fixes the default set, so later accounts are added only when pinned. */
export function togglePin(
  pins: SidebarUsagePins,
  key: string,
  accounts: ReadonlyArray<LimitAccount>,
): NonNullable<SidebarUsagePins> {
  const current = pins?.pinned ?? accounts.map((account) => account.key);
  return {
    ...pins,
    pinned: current.includes(key) ? current.filter((pinned) => pinned !== key) : [...current, key],
  };
}

/** Accounts in the user's order; accounts the order does not name follow in their own order. */
export function orderAccounts<Account extends { readonly key: string }>(
  pins: SidebarUsagePins,
  accounts: ReadonlyArray<Account>,
): ReadonlyArray<Account> {
  const order = pins?.order;
  if (!order?.length) return accounts;
  const rank = (account: Account) => {
    const at = order.indexOf(account.key);
    return at === -1 ? order.length : at;
  };
  return accounts.toSorted((left, right) => rank(left) - rank(right));
}

/** Moves one account to another's place in the displayed order, as a drop or a step does. */
export function moveAccount(
  pins: SidebarUsagePins,
  accounts: ReadonlyArray<LimitAccount>,
  key: string,
  toIndex: number,
): NonNullable<SidebarUsagePins> {
  const keys = orderAccounts(pins, accounts).map((account) => account.key);
  const from = keys.indexOf(key);
  if (from === -1 || toIndex < 0 || toIndex >= keys.length) return { ...pins };
  keys.splice(from, 1);
  keys.splice(toIndex, 0, key);
  return { ...pins, order: keys };
}
