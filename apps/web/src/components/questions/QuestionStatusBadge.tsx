import type { ThreadQuestionStatus } from "@weave/client-runtime/state/thread-questions";

import { Badge } from "../ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export type CardBadgeVariant =
  | "outline"
  | "secondary"
  | "info-outline"
  | "warning-outline"
  | "success-outline";

const STATUS: Record<
  ThreadQuestionStatus,
  { readonly label: string; readonly variant: CardBadgeVariant; readonly help: string }
> = {
  open: {
    label: "Open",
    variant: "outline",
    help: "Waiting on you. Choose an option or add a note to draft an answer.",
  },
  deferred: {
    label: "Snoozed",
    variant: "secondary",
    help: "Set aside and out of your count until it wakes or you reopen it.",
  },
  drafted: {
    label: "Drafted",
    variant: "secondary",
    help: "Your draft is saved here, not queued. Add to message puts it in the composer.",
  },
  "in-composer": {
    label: "In message",
    variant: "info-outline",
    help: "In your composer. It goes with your next message.",
  },
  "comment-in-composer": {
    label: "In message",
    variant: "info-outline",
    help: "Your note is in your composer as a discussion. It goes with your next message; the question stays open.",
  },
  sent: {
    label: "Sent · waiting for the agent",
    variant: "warning-outline",
    help: "Sent. The agent has not started the turn that carries it.",
  },
  discussing: {
    label: "Discussing",
    variant: "info-outline",
    help: "You took this into chat. The agent replies there and may ask it again as a newer question. You can still answer it here, or add another note.",
  },
  withdrawn: {
    label: "Withdrawn",
    variant: "warning-outline",
    help: "The agent withdrew this. You can still answer it.",
  },
  received: {
    label: "Received by the agent",
    variant: "success-outline",
    help: "The agent's turn that carries this answer has started.",
  },
  recorded: {
    label: "Recorded by the agent",
    variant: "success-outline",
    help: "The agent recorded this from your message. Reopen it if the agent misread you.",
  },
  dismissed: {
    label: "Dismissed",
    variant: "outline",
    help: "Closed without an answer. The agent is told with your next message.",
  },
  replaced: {
    label: "Replaced",
    variant: "outline",
    help: "The agent replaced this with a newer question.",
  },
};

export function questionStatusLabel(status: ThreadQuestionStatus): string {
  return STATUS[status].label;
}

// The states an open card moves through while the user drafts. Sent and closed labels are
// longer, and the title may reflow once when the card reaches one.
const RESERVED_STATUSES: ReadonlyArray<ThreadQuestionStatus> = [
  "open",
  "drafted",
  "in-composer",
  "comment-in-composer",
  "deferred",
  "discussing",
  "withdrawn",
];
const RESERVED_LABELS = [...new Set(RESERVED_STATUSES.map((status) => STATUS[status].label))];

/**
 * A question's status, with what it means on hover; the same hue everywhere it shows. With
 * `reserveWidth` it takes the width of the widest label an open card shows, so the title beside
 * it does not reflow while the user drafts an answer.
 */
export function QuestionStatusBadge({
  status,
  reserveWidth = false,
}: {
  readonly status: ThreadQuestionStatus;
  readonly reserveWidth?: boolean;
}) {
  const badge = <CardStatusBadge {...STATUS[status]} />;
  if (!reserveWidth) return badge;
  // Every label sits hidden in the same grid cell, so the cell is as wide as the widest one. The
  // hidden labels are generated content, so neither the page's text nor a screen reader has them.
  // In a narrow card the cell takes its own row under the title, starting at the left edge.
  return (
    <span
      data-slot="question-status"
      className="inline-grid shrink-0 justify-items-end @max-[28rem]:basis-full @max-[28rem]:justify-items-start *:col-start-1 *:row-start-1 [&>[aria-hidden]>*]:before:content-[attr(data-label)]"
    >
      {RESERVED_LABELS.map((label) => (
        <span key={label} aria-hidden className="invisible flex">
          <Badge size="sm" data-label={label} />
        </span>
      ))}
      {badge}
    </span>
  );
}

/** The status alone, for a row that is itself a button and can hold no tooltip. */
export function QuestionStatusMark({
  status,
  className,
}: {
  readonly status: ThreadQuestionStatus;
  readonly className?: string;
}) {
  return (
    <Badge variant={STATUS[status].variant} size="sm" className={className}>
      {STATUS[status].label}
    </Badge>
  );
}

/** A card's status badge with its meaning on hover and focus, shared by every card kind. */
export function CardStatusBadge({
  label,
  variant,
  help,
}: {
  readonly label: string;
  readonly variant: CardBadgeVariant;
  readonly help: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant={variant} size="sm" />}>{label}</TooltipTrigger>
      <TooltipPopup side="top" className="max-w-72">
        {help}
      </TooltipPopup>
    </Tooltip>
  );
}
