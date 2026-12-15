import {
  type EnvironmentAccent,
  type EnvironmentAccentName,
  resolveEnvironmentAccent,
  withEnvironmentAccent,
} from "@weave/client-runtime/environment-accents";

import type { EnvironmentId } from "@weave/contracts";

import { persistClientSettingsUpdate, useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useEnvironment } from "~/state/environments";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

function environmentAccentCssColor(accent: EnvironmentAccent) {
  return `light-dark(${accent.light}, ${accent.dark})`;
}

/** The color this device gave an environment, or null when it has none. */
export function useEnvironmentAccent(environmentId: string | null): EnvironmentAccent | null {
  return useClientSettings((settings) =>
    environmentId === null
      ? null
      : resolveEnvironmentAccent(settings.environmentAccents, environmentId),
  );
}

/** Saves an environment's color on this device, or removes it when `name` is null. */
export function saveEnvironmentAccent(environmentId: string, name: EnvironmentAccentName | null) {
  return persistClientSettingsUpdate((current) => ({
    ...current,
    environmentAccents: withEnvironmentAccent(current.environmentAccents, environmentId, name),
  }));
}

export function EnvironmentAccentDot({
  accent,
  className,
}: {
  readonly accent: EnvironmentAccent;
  readonly className?: string;
}) {
  return (
    <span
      aria-hidden
      data-environment-accent={accent.name}
      className={cn("size-2 shrink-0 rounded-full", className)}
      style={{ backgroundColor: environmentAccentCssColor(accent) }}
    />
  );
}

/**
 * A thin bar on a row's leading edge; the row must be positioned. On a selected row the bar gets
 * an outline in the row's text color, since some accents nearly match a theme's selected fill.
 */
export function EnvironmentAccentEdge({
  environmentId,
  selected,
}: {
  readonly environmentId: string;
  readonly selected: boolean;
}) {
  const accent = useEnvironmentAccent(environmentId);
  if (accent === null) return null;
  return (
    <span
      aria-hidden
      data-environment-accent={accent.name}
      className={cn(
        "pointer-events-none absolute inset-y-1.5 start-0 w-0.5 rounded-full",
        selected && "start-px ring-1 ring-sidebar-foreground/80",
      )}
      style={{ backgroundColor: environmentAccentCssColor(accent) }}
    />
  );
}

/** A dot naming its environment on hover, for headers that show one environment's content. */
export function EnvironmentAccentMarker({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const accent = useEnvironmentAccent(environmentId);
  const label = useEnvironment(environmentId)?.label;
  if (accent === null) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={label ? `On ${label}` : `${accent.name} environment`}
            className="flex size-4 shrink-0 items-center justify-center"
          />
        }
      >
        <EnvironmentAccentDot accent={accent} />
      </TooltipTrigger>
      <TooltipPopup side="bottom">{label ?? accent.name}</TooltipPopup>
    </Tooltip>
  );
}
