import type { ArtifactQuestion } from "@weave/contracts";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Checkbox } from "../ui/checkbox";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useOptionTextClick } from "./optionClicks";

/**
 * A question's options as radios or checkboxes; recommendations are marked, never preselected.
 * Descriptions wrap in full beneath their label, or with `collapsed` are cut to one row and shown
 * in full on hover. Choosing the chosen option again clears it. Shown only, it is `disabled` and
 * takes no `onChoose`.
 */
// Memoized: each render rewrites the radios' name and type, which restyles the whole page.
export const QuestionOptions = memo(function QuestionOptions({
  question,
  chosenOptionIds,
  disabled,
  collapsed = false,
  onChoose,
}: {
  readonly question: Pick<
    ArtifactQuestion,
    "prompt" | "options" | "recommendedOptionIds" | "multiSelect"
  >;
  readonly chosenOptionIds: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly collapsed?: boolean;
  readonly onChoose?: (chosenOptionIds: ReadonlyArray<string>) => void;
}) {
  const endedSelection = useOptionTextClick(chosenOptionIds, onChoose);
  const recommended = (optionId: string) =>
    question.recommendedOptionIds.includes(optionId) ? (
      <Badge variant="info-outline" size="sm">
        Recommended
      </Badge>
    ) : null;
  const options = question.options.map((option) => (
    <label
      key={option.id}
      // A radio group never reports a click on its chosen option, so the label clears it, and keeps
      // the click from the radio's hidden input, which would choose the option again. A click the
      // label did forward there is the same click, so it is skipped.
      onClick={(event) => {
        if (event.target instanceof HTMLInputElement || endedSelection(event)) return;
        if (question.multiSelect || disabled || chosenOptionIds[0] !== option.id) return;
        event.preventDefault();
        onChoose?.([]);
      }}
      // The chosen row is outlined from the text colour as well as tinted, so it reads on any theme.
      className={cn(
        "flex min-w-0 cursor-pointer gap-2 rounded-md px-1.5 py-1 text-sm transition-colors hover:bg-muted/40 has-[[data-checked]]:ring-1 has-[[data-checked]]:ring-foreground/55 has-[[data-checked]]:ring-inset has-[[data-checked]]:bg-primary/10 has-[[data-disabled]]:cursor-default",
        collapsed ? "items-center" : "items-start",
      )}
    >
      {/* Matches the first text line's height, so the control stays centred on it as text wraps. */}
      <span className="flex h-5 shrink-0 items-center">
        {question.multiSelect ? (
          <Checkbox
            variant="contrast"
            checked={chosenOptionIds.includes(option.id)}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onChoose?.(
                checked
                  ? [...chosenOptionIds, option.id]
                  : chosenOptionIds.filter((id) => id !== option.id),
              )
            }
          />
        ) : (
          <Radio variant="contrast" value={option.id} disabled={disabled} />
        )}
      </span>
      {collapsed ? (
        <>
          <span className="shrink-0 font-medium">{option.label}</span>
          {recommended(option.id)}
          {option.description ? (
            <Tooltip>
              <TooltipTrigger
                render={<span className="min-w-0 flex-1 truncate text-muted-foreground" />}
              >
                {option.description}
              </TooltipTrigger>
              <TooltipPopup side="top" className="max-w-96">
                {option.description}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </>
      ) : (
        <span className="min-w-0 flex-1 wrap-break-word">
          <span className="font-medium">{option.label}</span>
          {recommended(option.id) ? <> {recommended(option.id)}</> : null}
          {option.description ? (
            <>
              {" "}
              <span className="text-muted-foreground">{option.description}</span>
            </>
          ) : null}
        </span>
      )}
    </label>
  ));
  return question.multiSelect ? (
    <div role="group" aria-label={question.prompt} className="flex flex-col gap-px">
      {options}
    </div>
  ) : (
    <RadioGroup
      aria-label={question.prompt}
      density="compact"
      value={chosenOptionIds[0] ?? ""}
      onValueChange={(value) => onChoose?.([value])}
    >
      {options}
    </RadioGroup>
  );
});
