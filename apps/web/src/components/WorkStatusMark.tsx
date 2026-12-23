import {
  WORK_STATUS,
  type WorkStatus,
  type WorkStatusTone,
} from "@weave/client-runtime/work-status";

import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

const MARK_TONE: Record<WorkStatusTone, string> = {
  warning: "text-warning",
  error: "text-error-foreground",
  info: "text-info-foreground",
  success: "text-success-foreground",
  quiet: "text-muted-foreground",
};

const TEXT_TONE: Record<WorkStatusTone, string> = {
  ...MARK_TONE,
  warning: "text-warning-foreground",
};

/** The color of words that say a status. */
export const workStatusTextClass = (status: WorkStatus) => TEXT_TONE[WORK_STATUS[status].tone];

const SIZE = { xs: "size-3", sm: "size-3.5", md: "size-4" } as const;

/** A status's one symbol. It turns only while an agent runs. */
export function WorkStatusMark({
  status,
  text = WORK_STATUS[status].word,
  size = "sm",
  decorative = false,
  lastKnown = false,
}: {
  status: WorkStatus;
  /** What the tooltip and the accessible name say. */
  text?: string | undefined;
  size?: keyof typeof SIZE | undefined;
  /** Beside words that say it: no name and no tooltip of its own. */
  decorative?: boolean | undefined;
  /** How it stood when its computer went out of reach: the same shape without its color. */
  lastKnown?: boolean | undefined;
}) {
  const { tone, paths, disc } = WORK_STATUS[status];
  const mark = (
    <svg
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": text })}
      ref={status === "working" ? observeVisibleAnimation : undefined}
      data-work-status={status}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn(
        "shrink-0",
        SIZE[size],
        MARK_TONE[lastKnown ? "quiet" : tone],
        status === "working" && "motion-safe:visible-animate-spin",
      )}
    >
      {disc ? (
        <path
          d={disc}
          fill="currentColor"
          // Amber alone is too pale to make out on a light list.
          className={
            tone === "warning" ? "stroke-warning-foreground dark:stroke-current" : undefined
          }
        />
      ) : null}
      {paths.map((path) => (
        <path key={path} d={path} className={disc && "stroke-black"} strokeWidth={disc && 3} />
      ))}
    </svg>
  );
  if (decorative) return mark;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex shrink-0" />}>{mark}</TooltipTrigger>
      <TooltipPopup className="max-w-80 break-words">{text}</TooltipPopup>
    </Tooltip>
  );
}
