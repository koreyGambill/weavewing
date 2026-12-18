import { ChevronDownIcon, ChevronUpIcon, ChevronsDownIcon, PaperclipIcon } from "lucide-react";

import type { ReactNode } from "react";

import { Button } from "../ui/button";

export function WorkspaceFileDropOverlay() {
  return (
    <div
      className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/60 bg-primary/[0.035]"
      data-chat-workspace-drop-overlay="true"
    >
      <div
        role="status"
        className="flex items-center gap-2 rounded-full border border-primary/25 bg-background/95 px-4 py-2.5 text-sm font-medium text-foreground shadow-lg"
      >
        <PaperclipIcon className="size-4 text-primary" aria-hidden="true" />
        Drop files to attach
      </div>
    </div>
  );
}

/**
 * Sits `bottom` pixels up, clear of the composer and its attached banners. The summary names
 * what waits at the end of the timeline, which is out of view while it shows.
 */
export function ScrollToEndButton(props: {
  readonly bottom: number;
  readonly summary: string | null;
  readonly onScrollToEnd: () => void;
}) {
  return (
    <div
      className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex justify-center py-1.5"
      style={{ bottom: props.bottom }}
    >
      <Button
        data-scroll-to-end="true"
        onPointerDown={(event) => event.preventDefault()}
        onClick={props.onScrollToEnd}
        className="pointer-events-auto"
        size="xs"
        variant="glass"
      >
        <ChevronDownIcon className="size-3.5" />
        Scroll to end
        {props.summary === null ? null : (
          <span className="text-muted-foreground">
            <span aria-hidden>· </span>
            {props.summary}
          </span>
        )}
      </Button>
    </div>
  );
}

/** Prompt jumps and the live end stay together along the composer row. */
export function TimelineNavigationControls({
  previous,
  next,
  awayFromEnd,
  summary,
  onPrevious,
  onNext,
  onEnd,
}: {
  readonly previous: boolean;
  readonly next: boolean;
  readonly awayFromEnd: boolean;
  readonly summary: string | null;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
  readonly onEnd: () => void;
}) {
  const endSummary = awayFromEnd ? summary : null;
  return (
    <div
      role="group"
      aria-label="Timeline navigation"
      className="ms-auto flex shrink-0 items-center gap-1"
    >
      {endSummary === null ? null : (
        <span
          aria-hidden
          className="me-1 hidden max-w-40 truncate text-xs text-muted-foreground @min-[44rem]:inline"
        >
          {endSummary}
        </span>
      )}
      <TimelineNavigationButton label="Previous prompt" disabled={!previous} onClick={onPrevious}>
        <ChevronUpIcon />
      </TimelineNavigationButton>
      <TimelineNavigationButton label="Next prompt" disabled={!next} onClick={onNext}>
        <ChevronDownIcon />
      </TimelineNavigationButton>
      <TimelineNavigationButton
        label={endSummary === null ? "Scroll to end" : `Scroll to end · ${endSummary}`}
        disabled={!awayFromEnd}
        onClick={onEnd}
      >
        <ChevronsDownIcon />
      </TimelineNavigationButton>
    </div>
  );
}

function TimelineNavigationButton({
  label,
  disabled,
  onClick,
  children,
}: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Button
      size="icon-xs"
      variant="glass"
      aria-label={label}
      title={label}
      aria-disabled={disabled}
      onPointerDown={(event) => event.preventDefault()}
      onClick={disabled ? undefined : onClick}
    >
      {children}
    </Button>
  );
}
