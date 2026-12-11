import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatFullTimestamp } from "~/timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export type CardIdKind = "question" | "design" | "decision" | "answer";

/** What each kind of numbered card is and how answering it works, shown behind its id. */
export const CARD_ID_HELP: Record<
  CardIdKind,
  { readonly what: string; readonly answering: string; readonly asked: string }
> = {
  question: {
    what: "A question the agent asked you, numbered Q in this thread.",
    answering:
      "Pick an option, write a note, or both, then Add to message. Nothing reaches the agent until you send.",
    asked: "Asked",
  },
  design: {
    what: "A design choice group: options shown as mockups so you can compare them, numbered G in this thread.",
    answering:
      "A set of choices asked together, each with its own question number. Pick per choice, then answer all.",
    asked: "Asked",
  },
  decision: {
    what: "A decision the agent recorded from what you said, numbered D. It applies only once you confirm it.",
    answering:
      "Confirm it, correct its wording, or discard it. Confirmed decisions reach later turns within their scope.",
    asked: "Recorded",
  },
  answer: {
    what: "The agent's answer to a question you asked with Track answer, numbered A in this thread.",
    answering:
      "Got it closes the answer. Discuss writes a follow-up in your message, and sending it makes the answer owed again.",
    asked: "Asked",
  },
};

/** This card's own facts, shown under its kind's help. */
export interface CardIdFacts {
  readonly kind: CardIdKind;
  readonly askedAt?: string | undefined;
  readonly state?: string | undefined;
  /** A design group's question numbers. */
  readonly questionIds?: ReadonlyArray<string> | undefined;
}

/**
 * A card's id, such as Q3 or G2, that explains on hover and focus what the kind of card is, how
 * answering it works, and this card's own facts.
 */
export function CardIdLabel({
  refLabel,
  facts,
  className,
}: {
  readonly refLabel: string;
  readonly facts: CardIdFacts;
  readonly className?: string;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const help = CARD_ID_HELP[facts.kind];
  const details = [
    facts.questionIds && facts.questionIds.length > 0
      ? `Questions ${facts.questionIds.join(", ")}`
      : null,
    facts.state ? `State: ${facts.state}` : null,
    facts.askedAt ? `${help.asked} ${formatFullTimestamp(facts.askedAt, timestampFormat)}` : null,
  ].filter((line) => line !== null);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            className={cn(
              "cursor-help rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              className,
            )}
          />
        }
      >
        {refLabel}
      </TooltipTrigger>
      <TooltipPopup side="top" className="max-w-80">
        <div className="space-y-1">
          <p>{help.what}</p>
          <p>{help.answering}</p>
          {details.length > 0 ? (
            <p className="text-muted-foreground">{details.join(" · ")}</p>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
