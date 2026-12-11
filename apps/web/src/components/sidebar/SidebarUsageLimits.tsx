import { minuteTickMs } from "@weave/client-runtime/clock";
import {
  formatDuration,
  formatResetsIn,
  limitsAgeNote,
  limitsNotice,
  type LimitAccount,
} from "@weave/shared/usageLimits";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../ui/preview-card";
import {
  isPinned,
  limitAccountLabel,
  sidebarLimitReading,
  type SidebarLimitLevel,
} from "../usage/sidebarUsageLimits.logic";
import { readUsagePagePreferences, saveUsagePagePreferences } from "../usage/usagePagePreferences";
import { useSidebarLimitAccounts, useSidebarUsagePins } from "../usage/sidebarUsagePins";

const LEVEL_FILL: Record<SidebarLimitLevel, string> = {
  ok: "bg-success",
  warning: "bg-warning",
  critical: "bg-destructive",
};

function LimitBar({ account }: { readonly account: LimitAccount }) {
  const reading = sidebarLimitReading(account.limits);
  const stale = useDeadlinePassed(reading?.staleAt ?? null);
  if (!reading) {
    return (
      <span
        data-limit-bar="unknown"
        className="h-3.5 w-1.75 shrink-0 rounded-xs border border-dashed border-muted-foreground"
      />
    );
  }
  return (
    <span
      data-limit-bar={reading.level}
      data-stale={stale || undefined}
      className={cn(
        "relative h-3.5 w-1.75 shrink-0 overflow-hidden rounded-xs bg-muted-foreground/25",
        stale && "opacity-45",
      )}
    >
      <span
        className={cn("absolute inset-x-0 bottom-0", LEVEL_FILL[reading.level])}
        style={{ height: `${reading.usedPercent}%` }}
      />
    </span>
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

/** One bar per pinned account, filled to its tightest limit. Opens the Usage panel. */
export function SidebarUsageLimits({ onOpen }: { readonly onOpen?: () => void }) {
  const accounts = useSidebarLimitAccounts();
  const [pins] = useSidebarUsagePins();
  const pinned = accounts.filter((account) => isPinned(pins, account.key));
  if (pinned.length === 0) return null;

  const openUsage = () => {
    const preferences = readUsagePagePreferences();
    if (preferences.metric !== "limits") {
      saveUsagePagePreferences({ ...preferences, metric: "limits" });
    }
    useToolSidebarStore.getState().dispatch({ type: "show", view: "usage" });
    onOpen?.();
  };

  return (
    <div className="ms-1 flex min-w-0 flex-1 items-center">
      <PreviewCard>
        <PreviewCardTrigger
          delay={150}
          render={
            <Button variant="ghost" size="xs" aria-label={chartLabel(pinned)} onClick={openUsage} />
          }
        >
          <span aria-hidden className="flex items-center gap-1.5">
            {pinned.map((account) => (
              // The provider's mark names each bar without a hover.
              <span key={account.key} className="flex items-center gap-0.5">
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
                <LimitBar account={account} />
              </span>
            ))}
          </span>
        </PreviewCardTrigger>
        <PreviewCardPopup side="top" align="start">
          <LimitSummary accounts={pinned} />
        </PreviewCardPopup>
      </PreviewCard>
    </div>
  );
}
