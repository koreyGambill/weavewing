import { minuteTickMs } from "@weave/client-runtime/clock";
import {
  formatDuration,
  formatResetsIn,
  limitsAgeNote,
  limitsNotice,
  type LimitAccount,
} from "@weave/shared/usageLimits";

import { useLayoutEffect, useState } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { useNowMinute } from "../../hooks/useNowMinute";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../ui/preview-card";
import {
  isPinned,
  limitAccountLabel,
  orderAccounts,
  showsProviderIcons,
  sidebarLimitReading,
  type SidebarLimitLevel,
} from "../usage/sidebarUsageLimits.logic";
import { readUsagePagePreferences, saveUsagePagePreferences } from "../usage/usagePagePreferences";
import { useSidebarLimitAccounts, useSidebarUsagePins } from "../usage/sidebarUsagePins";

const LEVEL_STROKE: Record<SidebarLimitLevel, string> = {
  ok: "text-success",
  warning: "text-warning",
  critical: "text-destructive",
};

// A 14px ring with a 36% hole, so the arc is thick enough to read at sidebar size.
const RING_CENTER = 7;
const RING_STROKE = 4.5;
const RING_RADIUS = RING_CENTER - RING_STROKE / 2;

/** Fills clockwise from the top to the tightest limit's used percent. Static: no animation. */
function LimitRing({ account }: { readonly account: LimitAccount }) {
  const reading = sidebarLimitReading(account.limits);
  const stale = useDeadlinePassed(reading?.staleAt ?? null);
  if (!reading) {
    return (
      <svg data-limit-ring="unknown" viewBox="0 0 14 14" className="size-3.5 shrink-0" aria-hidden>
        <circle
          cx={RING_CENTER}
          cy={RING_CENTER}
          r={RING_CENTER - 0.5}
          fill="none"
          strokeWidth="1"
          strokeDasharray="2 2"
          className="stroke-muted-foreground"
        />
      </svg>
    );
  }
  return (
    <svg
      data-limit-ring={reading.level}
      data-stale={stale || undefined}
      viewBox="0 0 14 14"
      className={cn("size-3.5 shrink-0", stale && "opacity-45")}
      aria-hidden
    >
      <circle
        cx={RING_CENTER}
        cy={RING_CENTER}
        r={RING_RADIUS}
        fill="none"
        strokeWidth={RING_STROKE}
        className="stroke-muted-foreground/25"
      />
      <circle
        data-limit-arc=""
        cx={RING_CENTER}
        cy={RING_CENTER}
        r={RING_RADIUS}
        fill="none"
        strokeWidth={RING_STROKE}
        stroke="currentColor"
        pathLength={100}
        strokeDasharray={`${reading.usedPercent} 100`}
        transform={`rotate(-90 ${RING_CENTER} ${RING_CENTER})`}
        className={LEVEL_STROKE[reading.level]}
      />
    </svg>
  );
}

function LimitSummaryRow({
  account,
  now,
}: {
  readonly account: LimitAccount;
  readonly now: number;
}) {
  const reading = sidebarLimitReading(account.limits);
  const stale = reading !== null && now >= reading.staleAt;
  const resets = reading ? formatResetsIn(reading.window, now) : null;
  const failureNote =
    account.limits.refreshFailure || account.limits.unavailable?.reason === "probeFailed"
      ? limitsAgeNote(account.limits, now)
      : null;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5">
      <span className="truncate font-medium text-foreground">{limitAccountLabel(account)}</span>
      <span className="text-end text-foreground tabular-nums">
        {reading ? `${reading.usedPercent}% used` : "Unavailable"}
      </span>
      <span className="col-span-2 text-muted-foreground">
        {reading
          ? [
              reading.window.label,
              resets,
              stale ? `read ${formatDuration(now - reading.observedAt)} ago` : null,
            ]
              .filter(Boolean)
              .join(" · ")
          : (limitsNotice(account.limits) ?? "No limits reported.")}
      </span>
      {failureNote ? <span className="col-span-2 text-muted-foreground">{failureNote}</span> : null}
    </li>
  );
}

function LimitSummary({ accounts }: { readonly accounts: ReadonlyArray<LimitAccount> }) {
  const now = minuteTickMs(useNowMinute());
  return (
    <div className="flex w-64 max-w-[calc(100vw-3rem)] flex-col gap-2 p-3 text-xs">
      <span className="text-sm font-medium text-foreground">Usage limits</span>
      <ul className="flex flex-col gap-2">
        {accounts.map((account) => (
          <LimitSummaryRow key={account.key} account={account} now={now} />
        ))}
      </ul>
    </div>
  );
}

function chartLabel(accounts: ReadonlyArray<LimitAccount>): string {
  const readings = accounts.flatMap((account) => {
    const reading = sidebarLimitReading(account.limits);
    return reading ? [{ account, reading }] : [];
  });
  const worst = readings.reduce<(typeof readings)[number] | undefined>(
    (current, next) =>
      !current || next.reading.usedPercent > current.reading.usedPercent ? next : current,
    undefined,
  );
  const unknown = accounts.length - readings.length;
  const parts = [
    worst
      ? `${limitAccountLabel(worst.account)} ${worst.reading.window.label} ${worst.reading.usedPercent}% used`
      : "unavailable",
    worst && unknown > 0 ? `${unknown} unavailable` : null,
  ];
  return `Usage limits: ${parts.filter(Boolean).join(", ")}. Open Usage`;
}

/**
 * Whether the meters fit the room the footer leaves them. The slot grows from a zero basis, so its
 * width never depends on whether the meters show, and hiding them cannot make them fit again.
 */
function useMetersFit() {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [fits, setFits] = useState(true);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- measures the footer slot against the meters before paint and remeasures through a ResizeObserver
  useLayoutEffect(() => {
    const meters = slot?.firstElementChild;
    if (!slot || !(meters instanceof HTMLElement)) return;
    const measure = () => setFits(meters.offsetWidth <= slot.clientWidth);
    measure();
    return observeResize([slot, meters], measure);
  }, [slot]);
  return [setSlot, fits] as const;
}

/** One ring per pinned account, filled to its tightest limit. Opens and closes the Usage panel. */
export function SidebarUsageLimits({ onOpen }: { readonly onOpen?: () => void }) {
  const accounts = useSidebarLimitAccounts();
  const [slotRef, fits] = useMetersFit();
  const [pins] = useSidebarUsagePins();
  const usageOpen = useToolSidebarStore((state) => state.open && state.view === "usage");
  const pinned = orderAccounts(pins, accounts).filter((account) => isPinned(pins, account.key));
  if (pinned.length === 0) return null;
  const icons = showsProviderIcons(pins);

  const toggleUsage = () => {
    // A second show request would keep the panel open and also cancel the outside-click dismissal.
    if (usageOpen) {
      useToolSidebarStore.getState().dispatch({ type: "close" });
      return;
    }
    const preferences = readUsagePagePreferences();
    if (preferences.metric !== "limits") {
      saveUsagePagePreferences({ ...preferences, metric: "limits" });
    }
    useToolSidebarStore.getState().dispatch({ type: "show", view: "usage" });
    onOpen?.();
  };

  return (
    // As the window narrows the sidebar gives way to the chat; the meters go first, whole, rather
    // than squeezing the footer's other controls or showing a sliver.
    <div
      ref={slotRef}
      data-sidebar-usage-limits=""
      className={cn("ms-1 flex min-w-0 flex-1 items-center", !fits && "invisible")}
    >
      <span className="flex shrink-0">
        <PreviewCard>
          <PreviewCardTrigger
            delay={150}
            render={
              <Button
                variant="ghost"
                size="xs"
                aria-label={chartLabel(pinned)}
                aria-expanded={usageOpen}
                onClick={toggleUsage}
              />
            }
          >
            <span aria-hidden className="flex items-center gap-1.5">
              {pinned.map((account) => (
                // The provider's mark names each ring without a hover; without it the summary does.
                <span key={account.key} className="flex items-center gap-0.5">
                  {icons ? (
                    <ProviderInstanceIcon
                      driverKind={account.driver}
                      displayName={
                        account.displayName ??
                        providerClients.get(account.driver)?.label ??
                        String(account.driver)
                      }
                      className="size-3"
                      iconClassName="size-3"
                    />
                  ) : null}
                  <LimitRing account={account} />
                </span>
              ))}
            </span>
          </PreviewCardTrigger>
          <PreviewCardPopup side="top" align="start">
            <LimitSummary accounts={pinned} />
          </PreviewCardPopup>
        </PreviewCard>
      </span>
    </div>
  );
}
