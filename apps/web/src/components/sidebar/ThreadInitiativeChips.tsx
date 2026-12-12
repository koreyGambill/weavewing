import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentId, Group, ThreadId } from "@weave/contracts";
import { TargetIcon } from "lucide-react";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { groupProjectionsAtom } from "../../state/groups";
import { initiativesByThread } from "../initiative/goals";
import { Badge } from "../ui/badge";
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

function stop(event: PointerEvent | KeyboardEvent) {
  event.stopPropagation();
}

export function ThreadInitiativeChips({
  initiatives,
  onFilter,
}: {
  initiatives: readonly Group[];
  onFilter: ((groupId: string) => void) | undefined;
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
      {initiatives.slice(0, SHOWN).map((initiative) => (
        <Tooltip key={initiative.id}>
          <TooltipTrigger
            render={
              <Badge
                size="sm"
                variant="outline"
                className={cn("min-w-0", width)}
                aria-label={`Show only initiative ${initiative.name}`}
                render={onFilter ? <button type="button" /> : undefined}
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
          <TooltipPopup>{initiative.name}</TooltipPopup>
        </Tooltip>
      ))}
      {rest.length > 0 && (
        <Tooltip>
          <TooltipTrigger render={<Badge size="sm" variant="outline" />}>
            +{rest.length}
          </TooltipTrigger>
          <TooltipPopup>{rest.map((initiative) => initiative.name).join(", ")}</TooltipPopup>
        </Tooltip>
      )}
    </span>
  );
}
