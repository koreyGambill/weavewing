import type { ProviderDriverKind } from "@weave/contracts";
import {
  ArrowLeftIcon,
  BotIcon,
  CornerDownRightIcon,
  GitBranchIcon,
  Undo2Icon,
} from "lucide-react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

/** A relationship and its available actions in the thread header. */
export interface ThreadHeaderRelationship {
  readonly kind: "subagent" | "fork" | "child";
  readonly title: string;
  readonly environmentLabel?: string | undefined;
  readonly provider?: {
    readonly driverKind: ProviderDriverKind;
    readonly displayName: string;
    readonly accentColor?: string | undefined;
    readonly acpRegistryAgentId?: string | undefined;
    readonly acpRegistryIconUrl?: string | undefined;
  } | null;
  readonly openLabel?: string;
  readonly open?: (() => void) | undefined;
  readonly onBringBack?: (() => void) | undefined;
}

const relationshipPresentation = {
  subagent: { label: "Subagent of", icon: BotIcon, variant: "warning-outline" },
  fork: { label: "Fork of", icon: GitBranchIcon, variant: "info-outline" },
  child: { label: "Child of", icon: CornerDownRightIcon, variant: "outline" },
} as const;

function relationshipDescription(relationship: ThreadHeaderRelationship) {
  const { kind, title, environmentLabel } = relationship;
  const parent = environmentLabel ? `${environmentLabel} · ${title}` : title;
  return `${relationshipPresentation[kind].label} ${parent}`;
}

function relationshipAction(relationship: ThreadHeaderRelationship) {
  return relationship.kind === "subagent" ? relationship.open : relationship.onBringBack;
}

/** Opens the related thread when it is reachable from this client. */
export function ThreadRelationshipChip({
  relationship,
}: {
  relationship: ThreadHeaderRelationship;
}) {
  const { kind, provider, open, openLabel } = relationship;
  const { icon: Icon, variant } = relationshipPresentation[kind];
  const description = relationshipDescription(relationship);
  return (
    <div
      className={cn(
        "min-w-0 max-w-[32%] shrink-0",
        relationshipAction(relationship) && "@max-[21rem]/thread-header:hidden",
      )}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Badge
              variant={variant}
              size="control"
              className="max-w-full"
              render={open ? <button type="button" onClick={open} /> : undefined}
              aria-label={description}
              tabIndex={open ? undefined : 0}
            />
          }
        >
          {kind === "subagent" && provider ? (
            <span aria-hidden="true" className="flex shrink-0">
              <ProviderInstanceIcon {...provider} size="compact" />
            </span>
          ) : (
            <Icon aria-hidden="true" />
          )}
          <span className="min-w-0 truncate @max-[32rem]/thread-header:hidden">{description}</span>
        </TooltipTrigger>
        <TooltipPopup side="top">
          {description}
          {openLabel ? ` · ${openLabel}` : null}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}

/** Keeps the relationship's action available when the thread tile is narrow. */
export function ThreadRelationshipAction({
  relationship,
}: {
  relationship: ThreadHeaderRelationship;
}) {
  const subagent = relationship.kind === "subagent";
  const action = relationshipAction(relationship);
  if (!action) return null;
  const label = subagent ? "Back to parent" : "Bring back";
  const Icon = subagent ? ArrowLeftIcon : Undo2Icon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="compact"
            variant="outline"
            aria-label={label}
            onClick={action}
          />
        }
      >
        <Icon aria-hidden="true" />
        <span className="@max-[28rem]/thread-header:hidden">{label}</span>
      </TooltipTrigger>
      <TooltipPopup side="top">
        {label} · {relationshipDescription(relationship)}
      </TooltipPopup>
    </Tooltip>
  );
}
