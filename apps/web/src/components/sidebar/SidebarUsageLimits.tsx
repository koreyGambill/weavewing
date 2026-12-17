import { minuteTickMs } from "@weave/client-runtime/clock";
import {
  formatDuration,
  formatResetsIn,
  limitsAgeNote,
  limitsNotice,
  type LimitAccount,
  runOutOf,
} from "@weave/shared/usageLimits";
import { ArrowDownIcon, ArrowUpIcon, MinusIcon } from "lucide-react";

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
  isPaceStyle,
  isPinned,
  limitAccountLabel,
  orderAccounts,
  showsProviderIcons,
  limitMeasure,
  limitStepColor,
  limitStepFor,
  limitSteps,
  limitPercent,
  paceReading,
  sidebarLimitReading,
  sidebarMeterStyle,
  type LimitColorStep,
  type LimitMeasure,
  type PaceAdvice,
  type PaceReading,
  type SidebarLimitReading,
  type SidebarMeterStyle,
} from "../usage/sidebarUsageLimits.logic";
import { readUsagePagePreferences, saveUsagePagePreferences } from "../usage/usagePagePreferences";
import { useSidebarLimitAccounts, useSidebarUsagePins } from "../usage/sidebarUsagePins";

// A 14px ring with a 36% hole, so the arc is thick enough to read at sidebar size.
const RING_CENTER = 7;
const RING_STROKE = 4.5;
const RING_RADIUS = RING_CENTER - RING_STROKE / 2;
// The trigger Button pulls every svg in by 2px each side and recolours any svg without a text
// colour; a ring keeps its full 14px of room and its step colour.
const RING_CLASS = "mx-0! size-3.5 text-current";
const CUBES = 4;
// Cubes fill from the bottom row up, left to right; the grid lays them out top row first.
const CUBE_FILL_ORDER = [2, 3, 0, 1];
// The pace rings keep the limit's arc thick and draw the window's thin inside it.
const PACE_OUTER_STROKE = 3;
const PACE_OUTER_RADIUS = RING_CENTER - PACE_OUTER_STROKE / 2;
const PACE_INNER_STROKE = 1.5;
const PACE_INNER_RADIUS = 2.5;

function RingMeter({ percent }: { readonly percent: number }) {
  return (
    <svg viewBox="0 0 14 14" className={RING_CLASS} aria-hidden>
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
        strokeDasharray={`${percent} 100`}
        transform={`rotate(-90 ${RING_CENTER} ${RING_CENTER})`}
      />
    </svg>
  );
}

function BarMeter({ percent }: { readonly percent: number }) {
  return (
    <span className="relative block h-3.5 w-1.75 overflow-hidden rounded-xs bg-muted-foreground/25">
      <span
        data-limit-fill=""
        className="absolute inset-x-0 bottom-0 bg-current"
        style={{ height: `${percent}%` }}
      />
    </span>
  );
}

/** Each cube is a quarter; one fills per quarter reached, rounded, and any share fills the first. */
function CubeMeter({ percent }: { readonly percent: number }) {
  const filled = percent > 0 ? Math.max(1, Math.round(percent / (100 / CUBES))) : 0;
  return (
    <span className="grid size-3.5 grid-cols-2 gap-0.5">
      {Array.from({ length: CUBES }, (_, cell) => (
        <span
          key={cell}
          data-limit-cube={CUBE_FILL_ORDER.indexOf(cell) < filled ? "filled" : "empty"}
          className={cn(
            "rounded-xs",
            CUBE_FILL_ORDER.indexOf(cell) < filled ? "bg-current" : "bg-muted-foreground/25",
          )}
        />
      ))}
    </span>
  );
}

function NumberMeter({ percent }: { readonly percent: number }) {
  return <span className="text-2xs leading-none font-semibold tabular-nums">{percent}%</span>;
}

const PACE_ADVICE: Record<
  PaceAdvice,
  { readonly hint: string; readonly icon: typeof ArrowUpIcon; readonly className: string }
> = {
  speedUp: { hint: "Room to spare: speed up", icon: ArrowUpIcon, className: "text-success" },
  steady: { hint: "On pace", icon: MinusIcon, className: "text-muted-foreground" },
  slowDown: {
    hint: "Running out early: slow down",
    icon: ArrowDownIcon,
    className: "text-warning-foreground",
  },
};

function PaceArrow({ advice }: { readonly advice: PaceAdvice }) {
  const { icon: Icon, className } = PACE_ADVICE[advice];
  return <Icon data-pace-advice={advice} aria-hidden className={cn("mx-0! size-3", className)} />;
}

/** The limit's share over the window's share, as "49/23". */
function PaceNumbers({ pace }: { readonly pace: PaceReading }) {
  return (
    <span className="text-2xs leading-none font-semibold tabular-nums">
      {pace.usage}
      <span className="font-normal text-muted-foreground">/{pace.window}</span>
    </span>
  );
}

/** The limit's share as a fill, with a tick at the window's share. */
function PaceBar({ pace }: { readonly pace: PaceReading }) {
  return (
    <span className="relative block h-1.5 w-7 rounded-full bg-muted-foreground/25">
      <span
        data-limit-fill=""
        className="absolute inset-y-0 left-0 rounded-full bg-current"
        style={{ width: `${pace.usage}%` }}
      />
      <span
        data-window-tick=""
        className="absolute -inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
        style={{ left: `clamp(1px, ${pace.window}%, calc(100% - 1px))` }}
      />
    </span>
  );
}

/** The limit's share as the outer ring and the window's share as a thin inner ring. */
function PaceRings({ pace }: { readonly pace: PaceReading }) {
  return (
    <svg viewBox="0 0 14 14" className={RING_CLASS} aria-hidden>
      <circle
        cx={RING_CENTER}
        cy={RING_CENTER}
        r={PACE_OUTER_RADIUS}
        fill="none"
        strokeWidth={PACE_OUTER_STROKE}
        className="stroke-muted-foreground/25"
      />
      <circle
        data-limit-arc=""
        cx={RING_CENTER}
        cy={RING_CENTER}
        r={PACE_OUTER_RADIUS}
        fill="none"
        strokeWidth={PACE_OUTER_STROKE}
        stroke="currentColor"
        pathLength={100}
        strokeDasharray={`${pace.usage} 100`}
        transform={`rotate(-90 ${RING_CENTER} ${RING_CENTER})`}
      />
      <circle
        data-window-arc=""
        cx={RING_CENTER}
        cy={RING_CENTER}
        r={PACE_INNER_RADIUS}
        fill="none"
        strokeWidth={PACE_INNER_STROKE}
        className="stroke-foreground"
        pathLength={100}
        strokeDasharray={`${pace.window} 100`}
        transform={`rotate(-90 ${RING_CENTER} ${RING_CENTER})`}
      />
    </svg>
  );
}

/** The unread state of each style: a dashed outline of its shape, or a dash for numbers. */
function UnknownMeter({ style }: { readonly style: SidebarMeterStyle }) {
  if (style === "numbers" || style === "pace-numbers") {
    return <span className="text-2xs leading-none text-muted-foreground">–</span>;
  }
  if (style === "rings" || style === "pace-rings") {
    return (
      <svg viewBox="0 0 14 14" className={RING_CLASS} aria-hidden>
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
    <span
      className={cn(
        "block rounded-xs border border-dashed border-muted-foreground",
        style === "bars" ? "h-3.5 w-1.75" : style === "pace-bar" ? "h-1.5 w-7" : "size-3.5",
      )}
    />
  );
}

/** One account's tightest limit in the chosen style and step colour. Static: no animation. */
function LimitMeter({
  account,
  style,
  steps,
  measure,
}: {
  readonly account: LimitAccount;
  readonly style: SidebarMeterStyle;
  readonly steps: ReadonlyArray<LimitColorStep>;
  readonly measure: LimitMeasure;
}) {
  const reading = sidebarLimitReading(account.limits);
  const stale = useDeadlinePassed(reading?.staleAt ?? null);
  const now = minuteTickMs(useNowMinute());
  if (!reading) {
    return (
      <span data-limit-meter={style} data-limit-step="unknown" className="flex shrink-0">
        <UnknownMeter style={style} />
      </span>
    );
  }
  const step = limitStepFor(reading.usedPercent, steps);
  const color = limitStepColor(step);
  const percent = limitPercent(reading.window.usedPercent, measure);
  // Without a window clock there is nothing to pace against, so a pace style shows the share alone.
  const pace = isPaceStyle(style) ? paceReading(reading, measure, now) : null;
  return (
    <span
      data-limit-meter={style}
      data-limit-step={step && color ? step.color : "base"}
      data-stale={stale || undefined}
      className={cn(
        "flex shrink-0 items-center gap-0.5",
        !color && "text-success",
        // An overlay, so marking a reading stale never shifts the footer.
        stale &&
          "relative after:absolute after:inset-x-0 after:-bottom-1 after:h-px after:bg-muted-foreground",
      )}
      style={color ? { color } : undefined}
    >
      {pace ? (
        <>
          {style === "pace-rings" ? (
            <PaceRings pace={pace} />
          ) : style === "pace-bar" ? (
            <PaceBar pace={pace} />
          ) : (
            <PaceNumbers pace={pace} />
          )}
          <PaceArrow advice={pace.advice} />
        </>
      ) : style === "rings" || style === "pace-rings" ? (
        <RingMeter percent={percent} />
      ) : style === "bars" || style === "pace-bar" ? (
        <BarMeter percent={percent} />
      ) : style === "cubes" ? (
        <CubeMeter percent={percent} />
      ) : (
        <NumberMeter percent={percent} />
      )}
    </span>
  );
}

function LimitSummaryRow({
  account,
  now,
  measure,
  showPace,
}: {
  readonly account: LimitAccount;
  readonly now: number;
  readonly measure: LimitMeasure;
  readonly showPace: boolean;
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
        {reading ? measuredLabel(reading, measure) : "Unavailable"}
      </span>
      <span className="col-span-2 text-muted-foreground">
        {reading
          ? [
              reading.window.label,
              resets,
              stale ? `stale, read ${formatDuration(now - reading.observedAt)} ago` : null,
            ]
              .filter(Boolean)
              .join(" · ")
          : (limitsNotice(account.limits) ?? "No limits reported.")}
      </span>
      {showPace && reading ? (
        <PaceSummary account={account} reading={reading} now={now} measure={measure} />
      ) : null}
      {failureNote ? <span className="col-span-2 text-muted-foreground">{failureNote}</span> : null}
    </li>
  );
}

/** What a pace meter's two numbers and arrow say, spelled out. */
function PaceSummary({
  account,
  reading,
  now,
  measure,
}: {
  readonly account: LimitAccount;
  readonly reading: SidebarLimitReading;
  readonly now: number;
  readonly measure: LimitMeasure;
}) {
  const pace = paceReading(reading, measure, now);
  if (!pace) return null;
  const runOut = runOutOf(reading.window, now, account.limits.checkedAt);
  const { hint, className } = PACE_ADVICE[pace.advice];
  return (
    <>
      <span className="col-span-2 text-foreground tabular-nums">
        {pace.usage}% usage {measure} · {pace.window}% window{" "}
        {measure === "left" ? "left" : "elapsed"}
      </span>
      <span className={cn("col-span-2 flex items-center gap-1", className)}>
        <PaceArrow advice={pace.advice} />
        {pace.advice === "slowDown" && runOut?.kind === "at"
          ? `Runs out in ${formatDuration(runOut.at - now)}: slow down`
          : hint}
      </span>
    </>
  );
}

function LimitSummary({
  accounts,
  measure,
  showPace,
}: {
  readonly accounts: ReadonlyArray<LimitAccount>;
  readonly measure: LimitMeasure;
  readonly showPace: boolean;
}) {
  const now = minuteTickMs(useNowMinute());
  return (
    <div className="flex w-64 max-w-[calc(100vw-3rem)] flex-col gap-2 p-3 text-xs">
      <span className="text-sm font-medium text-foreground">Usage limits</span>
      <ul className="flex flex-col gap-2">
        {accounts.map((account) => (
          <LimitSummaryRow
            key={account.key}
            account={account}
            now={now}
            measure={measure}
            showPace={showPace}
          />
        ))}
      </ul>
    </div>
  );
}

function measuredLabel(reading: SidebarLimitReading, measure: LimitMeasure): string {
  return `${limitPercent(reading.window.usedPercent, measure)}% ${measure}`;
}

function chartLabel(accounts: ReadonlyArray<LimitAccount>, measure: LimitMeasure): string {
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
      ? `${limitAccountLabel(worst.account)} ${worst.reading.window.label} ${measuredLabel(worst.reading, measure)}`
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

/** One meter per pinned account, at its tightest limit. Opens and closes the Usage panel. */
export function SidebarUsageLimits({ onOpen }: { readonly onOpen?: () => void }) {
  const accounts = useSidebarLimitAccounts();
  const [slotRef, fits] = useMetersFit();
  const [pins] = useSidebarUsagePins();
  const usageOpen = useToolSidebarStore((state) => state.open && state.view === "usage");
  const pinned = orderAccounts(pins, accounts).filter((account) => isPinned(pins, account.key));
  if (pinned.length === 0) return null;
  const icons = showsProviderIcons(pins);
  const style = sidebarMeterStyle(pins);
  const steps = limitSteps(pins);
  const measure = limitMeasure(pins);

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
                aria-label={chartLabel(pinned, measure)}
                aria-expanded={usageOpen}
                onClick={toggleUsage}
              />
            }
          >
            <span aria-hidden className="flex items-center gap-1.5">
              {pinned.map((account) => (
                // The provider's mark names each meter without a hover; without it the summary does.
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
                  <LimitMeter account={account} style={style} steps={steps} measure={measure} />
                </span>
              ))}
            </span>
          </PreviewCardTrigger>
          <PreviewCardPopup side="top" align="start">
            <LimitSummary accounts={pinned} measure={measure} showPace={isPaceStyle(style)} />
          </PreviewCardPopup>
        </PreviewCard>
      </span>
    </div>
  );
}
