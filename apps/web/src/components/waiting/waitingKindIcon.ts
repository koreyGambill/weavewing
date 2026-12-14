import type { WaitingItemKind } from "@weave/contracts";
import {
  ListChecksIcon,
  MessageCircleQuestionIcon,
  MessageSquareReplyIcon,
  NotebookPenIcon,
  ScaleIcon,
  type LucideIcon,
} from "lucide-react";

/**
 * Each waiting kind's icon. Its own module so the always-mounted thread-list row reads it
 * without loading the waiting list and the cards behind it.
 */
export const WAITING_KIND_ICON: Record<WaitingItemKind, LucideIcon> = {
  question: MessageCircleQuestionIcon,
  task: ListChecksIcon,
};

export const WaitingAnswerIcon = MessageSquareReplyIcon;

/** The decisions' icon, as their chat cards show it. */
export const WaitingDecisionIcon = ScaleIcon;

/** Thread-record proposals' icon, as the record's view shows it. */
export const WaitingProposalIcon = NotebookPenIcon;
