import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, GroupId } from "@weave/contracts";
import { TargetIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useClientSettings } from "../../hooks/useSettings";
import { groupProjectionsAtom } from "../../state/groups";
import { Button } from "../ui/button";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { CheckedLabel } from "../ToolFilterMenuTrigger";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { questionTargets } from "./questionTarget.logic";

const NONE = "";
// Indent stops growing after a few levels, so deep goals keep room for their names.
const OPTION_INDENT = ["", "ps-4", "ps-7", "ps-10", "ps-13"];

/**
 * The goal or initiative a question is tagged with, as one compact menu: the current tag on the
 * button and the environment's live initiatives and goals inside. Picking one only retags the
 * question; the label changes once the server has the new tag.
 */
export function QuestionTargetMenu({
  environmentId,
  questionId,
  targetGroupId,
  disabled,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly questionId: string;
  readonly targetGroupId: GroupId | undefined;
  readonly disabled: boolean;
  readonly onChange: (targetGroupId: GroupId | null) => void;
}) {
  const enabled = useClientSettings((settings) => settings.initiativesEnabled);
  const projection = useAtomValue(groupProjectionsAtom).get(environmentId);
  const { options, current } = questionTargets(projection, targetGroupId);
  if (!enabled) return null;
  // An untagged question the user cannot tag, such as an answered one, shows nothing.
  if (current.kind === "none" && (disabled || options.length === 0)) return null;
  // With no groups to check the tag against, it can be neither named nor changed yet.
  const locked = disabled || current.kind === "unknown";

  const label =
    current.kind === "group"
      ? current.option.name
      : current.kind === "unavailable"
        ? "Goal unavailable"
        : current.kind === "unknown"
          ? "Goal not loaded"
          : "Add to goal";
  const change = disabled ? "" : " Change or clear it.";
  const help =
    current.kind === "group"
      ? `${questionId} is tagged with ${current.option.kind === "goal" ? "goal" : "arc"} ${current.option.path}${
          current.settled ? ", which is closed" : ""
        }.${change}`
      : current.kind === "unavailable"
        ? `${questionId} is tagged with a goal or arc that was deleted or that you cannot see.${change}`
        : current.kind === "unknown"
          ? `${questionId} has a goal, but this environment's goals have not loaded, so it can't be shown or changed yet.`
          : `Tag ${questionId} with the goal or arc it falls under, so it shows there.`;
  // A closed or unavailable tag stays checked until the user picks another.
  const value = current.kind === "none" ? NONE : (targetGroupId ?? NONE);
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger render={<span className="inline-flex min-w-0 max-w-full" />}>
          <MenuTrigger
            disabled={locked}
            aria-label={`Goal for ${questionId}: ${current.kind === "none" ? "none" : label}`}
            aria-description={help}
            render={
              <Button size="xs" variant="ghost-muted" disabled={locked} className="max-w-64" />
            }
          >
            <TargetIcon aria-hidden />
            <span
              className={cn(
                "min-w-0 truncate",
                current.kind === "group" && current.settled && "line-through",
              )}
            >
              {label}
            </span>
          </MenuTrigger>
        </TooltipTrigger>
        <TooltipPopup side="top" className="max-w-72">
          {help}
        </TooltipPopup>
      </Tooltip>
      <MenuPopup align="start" className="max-h-80 max-w-80">
        <MenuRadioGroup
          value={value}
          onValueChange={(next: string) => {
            if (next === value) return;
            if (next === NONE) return onChange(null);
            const option = options.find((candidate) => candidate.id === next);
            if (option !== undefined && !option.context) onChange(option.id);
          }}
        >
          <MenuRadioItem value={NONE} closeOnClick>
            <CheckedLabel>
              <span className="min-w-0 wrap-break-word">No goal</span>
            </CheckedLabel>
          </MenuRadioItem>
          {current.kind === "unavailable" ||
          (current.kind === "group" &&
            current.settled &&
            !options.some((option) => option.id === targetGroupId)) ? (
            <MenuRadioItem value={targetGroupId ?? NONE} disabled>
              <CheckedLabel>
                <span className="min-w-0 wrap-break-word">
                  {current.kind === "group"
                    ? `${current.option.path} (closed)`
                    : "Unavailable goal"}
                </span>
              </CheckedLabel>
            </MenuRadioItem>
          ) : null}
          {options.length > 0 ? <MenuSeparator /> : null}
          {options.map((option) => (
            <MenuRadioItem
              key={option.id}
              value={option.id}
              closeOnClick
              disabled={option.context}
              aria-label={`${option.kind === "goal" ? "Goal" : "Arc"} ${option.path}${option.context ? " (finished)" : ""}`}
            >
              <CheckedLabel>
                <span
                  className={cn(
                    "min-w-0 wrap-break-word",
                    OPTION_INDENT[Math.min(option.depth, OPTION_INDENT.length - 1)],
                    option.context && "text-muted-foreground",
                  )}
                >
                  {option.name}
                </span>
              </CheckedLabel>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
