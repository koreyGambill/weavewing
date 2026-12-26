import type { GoalContextRecord } from "@weave/contracts";
import { sentContextSections } from "@weave/shared/sentContext";
import { TargetIcon } from "lucide-react";

import { useEnvironment } from "~/state/environments";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { openInitiative } from "./initiative/openInitiative";
import { useGroupProjection } from "./initiative/state";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/**
 * Inline chip for a cited goal, in the composer and in sent messages. It shows the goal's current
 * name when its machine is readable here, marks a goal that no longer exists, and opens the goal on
 * its arc's page.
 */
export function GoalContextChip(props: { record: GoalContextRecord; copyMarkdown?: string }) {
  const { record } = props;
  const environment = useEnvironment(record.environmentId);
  const projection = useGroupProjection(record.environmentId).data;
  const goal = projection?.groups.find((group) => group.id === record.groupId);
  const missing = projection !== null && goal === undefined;
  const name = goal?.name ?? record.title;
  const initiative = record.initiative;
  const initiativeName =
    initiative &&
    (projection?.groups.find((group) => group.id === initiative.groupId)?.name ?? initiative.name);
  const machine = environment?.label.trim() || "a machine not in this app";
  const where = `${initiativeName ? `in ${initiativeName} ` : ""}on ${machine}`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            {...(missing ? { state: "invalid" as const } : {})}
            aria-label={`Goal, ${name}${missing ? ", no longer exists" : ""}`}
            data-markdown-copy={props.copyMarkdown}
            render={
              initiative && environment && !missing ? (
                <button
                  type="button"
                  onClick={() =>
                    openInitiative(record.environmentId, initiative.groupId, {
                      goalId: record.groupId,
                    })
                  }
                />
              ) : (
                <span tabIndex={0} />
              )
            }
          >
            <TargetIcon aria-hidden />
            <ContextChipLabel>{name}</ContextChipLabel>
          </ContextChip>
        }
      />
      <TooltipPopup side="top">
        {missing
          ? `This goal no longer exists ${where}`
          : `Goal ${where}${goal && goal.name !== record.title ? ` · cited as ${record.title}` : ""}`}
        {sentContextSections(record)
          .filter(({ label }) => label !== "Goal" && label !== "Arc")
          .map(({ label, text }) => (
            <span key={label} className="mt-1 block whitespace-pre-wrap wrap-anywhere">
              <span className="block text-muted-foreground">{label}</span>
              {text}
            </span>
          ))}
      </TooltipPopup>
    </Tooltip>
  );
}
