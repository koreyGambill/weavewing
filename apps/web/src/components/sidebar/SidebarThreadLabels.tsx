import { useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { RowFilterSymbol } from "./RowFilterSymbol";
import { RowSymbol } from "./RowSymbol";
import { ThreadLabelMark, useThreadLabelStyle } from "./threadLabelAccent";

function ThreadLabelChip({ label }: { readonly label: string }) {
  return (
    <span className="flex max-w-full min-w-0">
      <Badge size="sm" variant="label" className="max-w-full" style={useThreadLabelStyle(label)}>
        <span className="max-w-40 min-w-0 truncate leading-4">{label}</span>
      </Badge>
    </span>
  );
}

export function ThreadLabelChips({ labels }: { readonly labels: readonly string[] }) {
  return (
    <span className="mt-1 flex min-w-0 flex-wrap gap-1">
      {labels.map((label) => (
        <ThreadLabelChip key={label} label={label} />
      ))}
    </span>
  );
}

const CHIP_GAP = 4;
/** Room for "+9" after the last label shown. */
const MORE_WIDTH = 20;

/** How many labels fit on one line, always at least the first, which shortens instead. */
function countLabelsThatFit(widths: readonly number[], available: number): number {
  let used = 0;
  for (const [index, width] of widths.entries()) {
    used += width + (index === 0 ? 0 : CHIP_GAP);
    const more = index === widths.length - 1 ? 0 : CHIP_GAP + MORE_WIDTH;
    if (index > 0 && used + more > available) return index;
  }
  return widths.length;
}

/** Labels on one line. Those that do not fit are counted, and hover names them. */
export function ThreadLabelLine({ labels }: { readonly labels: readonly string[] }) {
  const lineRef = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(labels.length);
  const names = labels.join("\n");
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- counts the labels that fit before paint and recounts through a ResizeObserver
  useLayoutEffect(() => {
    const line = lineRef.current;
    if (!line) return;
    const chips = [...line.querySelectorAll<HTMLElement>("[data-label-chip]")];
    const measure = () =>
      setShown(
        countLabelsThatFit(
          chips.map((chip) => chip.offsetWidth),
          line.clientWidth,
        ),
      );
    measure();
    return observeResize([line, ...chips], measure);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Other labels mean other pills to measure and watch.
  }, [names]);
  const rest = labels.slice(shown);
  return (
    <span
      ref={lineRef}
      className="relative flex h-5 min-w-0 flex-1 items-center gap-1 overflow-hidden"
    >
      {labels.map((label, index) => (
        <span
          key={label}
          data-label-chip
          // A label left out keeps its width, so it can be counted in again.
          className={
            index < shown
              ? labels.length > 1
                ? "max-w-[calc(100%-1.5rem)] shrink-0"
                : "max-w-full shrink-0"
              : "invisible absolute max-w-[calc(100%-1.5rem)]"
          }
        >
          {/* As wide as its pill, whose width is what the line measures. */}
          <RowFilterSymbol
            kind="label"
            value={label}
            name={`Label: ${label}`}
            className="mx-0 max-w-full px-0"
          >
            <ThreadLabelChip label={label} />
          </RowFilterSymbol>
        </span>
      ))}
      {rest.length > 0 ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                role="img"
                aria-label={`Also labeled ${rest.join(", ")}`}
                className="shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums"
              />
            }
          >
            +{rest.length}
          </TooltipTrigger>
          <TooltipPopup side="top" className="max-w-64">
            <ThreadLabelChips labels={rest} />
          </TooltipPopup>
        </Tooltip>
      ) : null}
    </span>
  );
}

const MARKS_SHOWN = 2;

/** Labels by color alone, where a row has no line for their names; each says its own on hover. */
export function ThreadLabelMarks({ labels }: { readonly labels: readonly string[] }) {
  const rest = labels.slice(MARKS_SHOWN);
  return (
    // In a narrow list the title needs the room more.
    <span className="inline-flex shrink-0 items-center gap-0.5 @max-[14rem]/thread-list:hidden">
      {labels.slice(0, MARKS_SHOWN).map((label) => (
        <RowFilterSymbol
          key={label}
          kind="label"
          value={label}
          name={`Label: ${label}`}
          className="-mx-0.25 px-0.25 first:-ms-0.75 first:ps-0.75 last:-me-0.75 last:pe-0.75"
        >
          <ThreadLabelMark label={label} />
        </RowFilterSymbol>
      ))}
      {rest.length > 0 ? (
        <RowSymbol
          name={`Also labeled ${rest.join(", ")}`}
          className="text-2xs text-sidebar-muted-foreground tabular-nums"
        >
          +{rest.length}
        </RowSymbol>
      ) : null}
    </span>
  );
}
