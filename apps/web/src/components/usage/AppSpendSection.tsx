import type { UsageProviderKind, UsageSummaryInput } from "@weave/contracts";
import { formatTokens, formatUsd } from "@weave/shared/usageFormat";

import { cn } from "~/lib/utils";
import { useAppSpend, type EnvironmentUsageStatus } from "../../state/usage";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { mergeAppSpend } from "./appSpend";
import { figureClass } from "./figureClass";
import { UsageProviderChart } from "./UsageProviderChart";
import { PROVIDER_PRESENTATION } from "./usageProviders";

function appSpendLabel(serverCount: number): string {
  return `Estimated from token counts at list price for work run through this app on ${
    serverCount > 1 ? "the selected servers" : "this server"
  }. Not your bill; subscription usage is not charged this way.`;
}

/** Spend on turns the selected servers ran, labelled as an estimate beside the figures. */
export function AppSpendSection({
  window,
  selectedEnvironments,
  hiddenProviders,
  days,
  hour12,
  refreshing,
}: {
  readonly window: UsageSummaryInput;
  readonly selectedEnvironments: readonly EnvironmentUsageStatus[];
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly days: readonly string[];
  readonly hour12: boolean;
  readonly refreshing: boolean;
}) {
  const answer = useAppSpend(
    window,
    new Set(selectedEnvironments.map(({ environmentId }) => environmentId)),
  );
  if (answer === null) return null;
  const { spends } = answer;
  const loading = refreshing || answer.isPending;
  const totals = mergeAppSpend(spends, hiddenProviders);
  const pricedProviders = totals.providers
    .filter(({ costUsd }) => costUsd !== null)
    .map(({ provider }) => provider);
  const daily = window.resolution !== "hour" && days.length > 1 && pricedProviders.length > 0;

  return (
    <section
      aria-label="Spend through this app"
      aria-busy={loading}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium text-foreground">Spend through this app</h2>
        <p className="text-xs text-muted-foreground">{appSpendLabel(spends.length)}</p>
        {totals.providers.some(({ unpricedTokens }) => unpricedTokens > 0) ? (
          <p className={cn("text-xs text-muted-foreground", figureClass(loading))}>
            Some models have no saved price. Refresh updates the prices.
          </p>
        ) : null}
      </div>
      {totals.providers.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No turns ran through this app in this period.
        </p>
      ) : (
        <div
          className={cn(
            "grid gap-6 @3xl/usage-body:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]",
            figureClass(loading),
          )}
        >
          <div className="flex min-w-0 flex-col gap-4">
            {totals.providers.map(({ provider, costUsd, tokens, unpricedTokens }) => (
              <div key={provider} className="flex flex-col gap-1">
                <dl className="flex items-baseline justify-between gap-4">
                  <dt className="flex min-w-0 items-center gap-2 text-sm text-foreground">
                    <ProviderInstanceIcon
                      driverKind={PROVIDER_PRESENTATION[provider].driverKind}
                      displayName={PROVIDER_PRESENTATION[provider].label}
                      iconClassName="size-4"
                    />
                    <span className="truncate">{PROVIDER_PRESENTATION[provider].label}</span>
                  </dt>
                  <dd className="shrink-0 text-sm font-medium text-foreground tabular-nums">
                    {costUsd === null ? "Unpriced" : `about ${formatUsd(costUsd)}`}
                  </dd>
                </dl>
                <p className="text-xs text-muted-foreground">
                  {formatTokens(tokens)} tokens
                  {costUsd === null
                    ? " · no list price for these models"
                    : unpricedTokens > 0
                      ? ` · leaves out ${formatTokens(unpricedTokens)} with no list price`
                      : null}
                </p>
              </div>
            ))}
          </div>
          {daily ? (
            <div className="flex min-w-0 flex-col gap-3">
              <h3 className="text-sm font-medium text-foreground">Daily estimated spend</h3>
              <UsageProviderChart
                providers={pricedProviders}
                days={days}
                daily={totals.daily}
                hours={[]}
                hourly={[]}
                metric="cost"
                referenceTime={window.untilTime}
                resolution="day"
                timeZone={window.timeZone}
                hour12={hour12}
              />
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
