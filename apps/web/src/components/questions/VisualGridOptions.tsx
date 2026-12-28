import { designOptions, designStep, designToggledPick } from "@weave/client-runtime/design-groups";
import type { ThreadQuestion } from "@weave/contracts";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { QuestionOptionsSlot } from "./ThreadQuestionCard";
import {
  GRID_PAGE_ROWS,
  gridColumns,
  gridDrawingBackground,
  gridDrawingUrl,
} from "@weave/client-runtime/visual-grid";

/**
 * A grid question's options as small picture tiles, a fixed number of rows to a page. Picks stay
 * across pages, and a paged grid keeps its height so flipping never moves the controls.
 */
export function VisualGridOptions({
  question,
  chosenOptionIds,
  disabled,
  onChoose,
}: QuestionOptionsSlot & { readonly question: ThreadQuestion }) {
  const options = designOptions(question);
  const { appearance, variables } = useHtmlRenderTheme();
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(0);
  const observeWidth = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
  };
  const columns = gridColumns(width);
  const perPage = columns * GRID_PAGE_ROWS;
  const step = designStep(Math.ceil(options.length / perPage), page);
  const paged = options.length > perPage;
  const shown = options.slice(step.index * perPage, (step.index + 1) * perPage);
  const picked = options.filter((option) => chosenOptionIds.includes(option.id));
  const template = question.visual?.template;
  return (
    <div ref={observeWidth} className="min-w-0 space-y-2">
      <div
        role={question.multiSelect ? "group" : "radiogroup"}
        aria-label={question.prompt}
        className={cn("grid auto-rows-[5.5rem] gap-2", paged && "grid-rows-[repeat(3,5.5rem)]")}
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      >
        {shown.map((option) => {
          const chosen = chosenOptionIds.includes(option.id);
          const label = option.recommended ? `${option.title}, recommended` : option.title;
          const drawingUrl =
            option.drawing === null ? null : gridDrawingUrl(template, option.drawing, variables);
          const backgroundColor =
            option.drawing === null
              ? undefined
              : gridDrawingBackground(template, option.drawing, appearance);
          return (
            <Tooltip key={option.id}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    role={question.multiSelect ? "checkbox" : "radio"}
                    aria-checked={chosen}
                    aria-label={label}
                    disabled={disabled}
                    onClick={() =>
                      onChoose(designToggledPick(chosenOptionIds, option.id, question.multiSelect))
                    }
                    className={cn(
                      "relative flex min-w-0 flex-col items-center justify-center gap-1.5 rounded-lg border bg-background px-1.5 py-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset enabled:cursor-pointer enabled:hover:border-foreground/40",
                      chosen ? "border-primary ring-2 ring-primary" : "border-border",
                    )}
                  />
                }
              >
                {drawingUrl === null ? (
                  <span aria-hidden className="size-10 rounded-md bg-muted" />
                ) : (
                  <img
                    alt=""
                    draggable={false}
                    src={drawingUrl}
                    style={{ backgroundColor }}
                    className="pointer-events-none size-10 object-contain"
                  />
                )}
                <span className="w-full truncate text-center text-xs">{option.title}</span>
                {option.recommended ? (
                  <span
                    aria-hidden
                    className="absolute end-1.5 top-1.5 size-2 rounded-full bg-info"
                  />
                ) : null}
              </TooltipTrigger>
              <TooltipPopup side="top">
                {option.drawing === null ? null : (
                  <GridTooltipDrawing template={template} drawing={option.drawing} />
                )}
                <span className="block font-medium">{option.title}</span>
                {option.recommended ? <span className="block">Recommended</span> : null}
                {option.what ? <span className="block">{option.what}</span> : null}
              </TooltipPopup>
            </Tooltip>
          );
        })}
      </div>
      {paged ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Button
            size="icon-xs"
            variant="outline"
            aria-label="Previous page"
            disabled={step.previous === null}
            onClick={() => step.previous !== null && setPage(step.previous)}
          >
            <ChevronLeftIcon />
          </Button>
          <span aria-live="polite" className="tabular-nums">
            Page {step.label}
          </span>
          <Button
            size="icon-xs"
            variant="outline"
            aria-label="Next page"
            disabled={step.next === null}
            onClick={() => step.next !== null && setPage(step.next)}
          >
            <ChevronRightIcon />
          </Button>
          {picked.length === 0 ? (
            <span className="ms-auto">0 picked</span>
          ) : (
            <Tooltip>
              <TooltipTrigger render={<span className="ms-auto min-w-0 truncate" />}>
                {question.multiSelect || picked.length !== 1
                  ? `${picked.length} picked`
                  : `Picked: ${picked[0]?.title}`}
              </TooltipTrigger>
              <TooltipPopup side="top">
                {picked.map((option) => option.title).join(", ")}
              </TooltipPopup>
            </Tooltip>
          )}
        </div>
      ) : null}
    </div>
  );
}

function GridTooltipDrawing({
  template,
  drawing,
}: {
  readonly template: string | undefined;
  readonly drawing: string;
}) {
  const { appearance, variables } = useHtmlRenderTheme();
  const src = gridDrawingUrl(template, drawing, variables);
  return src === null ? null : (
    <img
      alt=""
      src={src}
      className="mx-auto my-1 size-24 object-contain"
      style={{ backgroundColor: gridDrawingBackground(template, drawing, appearance) }}
    />
  );
}
