import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentId, Group, ThreadId } from "@weave/contracts";
import { TargetIcon } from "lucide-react";
import type { KeyboardEvent, MouseEvent } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { groupProjectionsAtom } from "../../state/groups";
import { initiativesByThread } from "@weave/client-runtime/goals";
import { Badge } from "../ui/badge";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const SHOWN = 2;

export function useThreadInitiatives(thread: { environmentId: EnvironmentId; id: ThreadId }) {
  const enabled = useClientSettings((settings) => settings.initiativesEnabled);
  const projection = useAtomValue(groupProjectionsAtom).get(thread.environmentId);
  if (!enabled || !projection) return undefined;
  return initiativesByThread(projection).get(
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );
}

function stop(event: MouseEvent | KeyboardEvent) {
  event.stopPropagation();
}

export function ThreadInitiativeChips({
  initiatives,
  onFilter,
  activeId,
}: {
  initiatives: readonly Group[];
  onFilter: ((groupId: string) => void) | undefined;
  activeId: string | undefined;
}) {
  const rest = initiatives.slice(SHOWN);
  const width =
    initiatives.length === 1
      ? "max-w-full"
      : rest.length > 0
        ? "max-w-[min(8rem,42%)]"
        : "max-w-[min(8rem,calc(50%-0.125rem))]";
  return (
    <span className="flex w-full min-w-0 gap-1">
      {initiatives.slice(0, SHOWN).map((initiative, index) => {
        const active = initiative.id === activeId;
        return (
          <Tooltip key={initiative.id}>
            <TooltipTrigger
              render={
                <Badge
                  size="sm"
                  variant={active ? "info-outline" : "outline"}
                  className={cn(
                    "min-w-0",
                    width,
                    initiatives.length > 1 &&
                      (index === 0
                        ? "@max-[15rem]/thread-list:max-w-[calc(100%-2.5rem)]"
                        : "@max-[15rem]/thread-list:hidden"),
                  )}
                  aria-label={`Show only initiative ${initiative.name}`}
                  render={onFilter ? <button type="button" aria-pressed={active} /> : undefined}
                  {...(onFilter && {
                    onPointerDown: stop,
                    onKeyDown: stop,
                    onClick: (event: MouseEvent) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onFilter(initiative.id);
                    },
                  })}
                />
              }
            >
              <TargetIcon aria-hidden />
              <span className="truncate">{initiative.name}</span>
            </TooltipTrigger>
            <TooltipPopup>
              {active ? `Showing only ${initiative.name}. Click to show all.` : initiative.name}
            </TooltipPopup>
          </Tooltip>
        );
      })}
      {rest.length > 0 && (
        <MoreInitiatives rest={rest} className="@max-[15rem]/thread-list:hidden" />
      )}
      {initiatives.length > 1 && (
        <MoreInitiatives
          rest={initiatives.slice(1)}
          className="hidden @max-[15rem]/thread-list:inline-flex"
        />
      )}
    </span>
  );
}

function MoreInitiatives({ rest, className }: { rest: readonly Group[]; className: string }) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`${rest.length} more ${rest.length === 1 ? "initiative" : "initiatives"}`}
        onClick={stop}
        onPointerDown={stop}
        render={<Badge size="sm" variant="outline" className={className} render={<button />} />}
      >
        +{rest.length}
      </PopoverTrigger>
      <PopoverPopup
        aria-label="Hidden initiatives"
        align="start"
        width="sm"
        padding="compact"
        onPointerDown={stop}
        onContextMenu={stop}
        onClick={stop}
        onDoubleClick={stop}
      >
        <ul className="space-y-1 text-xs">
          {rest.map((initiative) => (
            <li key={initiative.id} className="wrap-anywhere">
              {initiative.name}
            </li>
          ))}
        </ul>
      </PopoverPopup>
    </Popover>
  );
}
