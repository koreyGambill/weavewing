import {
  itemReferences,
  nextReferencePosition,
  referencedItemKey,
  type ReferencedItem,
} from "@weave/client-runtime/state/waiting-item-references";
import { type MessageId, type ScopedThreadRef, userTurnAgeLabel } from "@weave/contracts";
import { CornerDownRightIcon } from "lucide-react";
import { use, useId, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useRelativeTimeState } from "~/hooks/useRelativeTimeState";
import type { AttentionCard } from "~/attentionCardInView";
import { cn } from "~/lib/utils";
import { formatFullTimestamp } from "~/timestampFormat";
import { revealItemReference } from "../chat/questionReferenceReveal";
import { TimelineRowCtx, type TimelineRowSharedState } from "../chat/timelineRowContext";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { CardIdLabel, type CardIdFacts } from "./CardIdLabel";

/** With `anchorDownTo`: a hint that never moves up over what its button is about. */
export const HINT_BELOW = {
  side: "bottom",
  collisionAvoidance: { side: "none", align: "shift", fallbackAxisSide: "none" },
} as const;

/** The trigger's column down to the end of `below`, so a hint under it covers nothing in between. */
export function anchorDownTo(trigger: HTMLElement | null, below: HTMLElement | null) {
  if (!trigger) return null;
  return {
    contextElement: trigger,
    getBoundingClientRect: () => {
      const { x, y, width, bottom } = trigger.getBoundingClientRect();
      return new DOMRect(x, y, width, (below?.getBoundingClientRect().bottom ?? bottom) - y);
    },
  };
}

/**
 * A card button with its hint on hover and focus; the hint stays reachable while disabled. With
 * `hintBelow` the hint opens under that element and never above the button, where it would cover
 * what the button is about.
 */
export function HelpButton({
  help,
  children,
  variant = "contrast-outline",
  size = "xs",
  hintBelow,
  ...props
}: {
  readonly help: string;
  readonly hintBelow?: RefObject<HTMLElement | null>;
  readonly children: ReactNode;
} & Pick<
  Parameters<typeof Button>[0],
  | "disabled"
  | "onClick"
  | "variant"
  | "size"
  | "aria-pressed"
  | "aria-label"
  | "aria-description"
  | "ref"
>) {
  const triggerRef = useRef<HTMLSpanElement>(null);
  return (
    <Tooltip>
      {/* A span keeps the hint reachable while the button is disabled. */}
      <TooltipTrigger
        render={<span ref={triggerRef} className="inline-flex max-w-full [&>button]:max-w-full" />}
      >
        <Button size={size} variant={variant} {...props}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipPopup
        className="max-w-72"
        {...(hintBelow
          ? {
              ...HINT_BELOW,
              anchor: () => anchorDownTo(triggerRef.current, hintBelow.current),
            }
          : {})}
      >
        {help}
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * How long ago an item was raised, such as "5m ago", with `verb` and the exact time on hover. It
 * ticks on its own, so the card around it never re-renders for the clock. `compact` drops "ago".
 * The hover names `turns` too, how many of the user's turns ago that was, where it is known.
 */
export function CardAge({
  since,
  verb,
  compact = false,
  turns = null,
}: {
  readonly since: string;
  /** What happened at `since`, such as "Asked". */
  readonly verb: string;
  readonly compact?: boolean;
  readonly turns?: number | null;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const relative = useRelativeTimeState(since);
  if (relative.status !== "relative") return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time
            dateTime={since}
            className="shrink-0 text-xs leading-6 tabular-nums text-muted-foreground"
          />
        }
      >
        {relative.suffix && !compact ? `${relative.value} ${relative.suffix}` : relative.value}
      </TooltipTrigger>
      <TooltipPopup side="top">
        {verb} {formatFullTimestamp(since, timestampFormat)}
        {turns === null ? null : ` · ${userTurnAgeLabel(turns)}`}
      </TooltipPopup>
    </Tooltip>
  );
}

const headingButtonClass =
  "flex min-w-0 flex-1 cursor-pointer rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/**
 * A settled card's one line: its ref, title and outcome, which expands to the read-only card,
 * followed by `controls` such as the status badge and Reopen.
 */
export function ThreadCardClosedLine({
  id,
  label,
  refLabel,
  idFacts,
  title,
  outcome,
  hint,
  expandRef,
  onExpand,
  stackOnNarrow = false,
  detail,
  children,
}: {
  readonly id: string | undefined;
  /** The section's accessible name, such as "Q3: Which backoff?". */
  readonly label: string;
  readonly refLabel: string;
  /** Set to explain the ref on hover; the ref then sits outside the expand button. */
  readonly idFacts?: CardIdFacts;
  readonly title: string;
  readonly outcome: string | null;
  /** More for the line's tooltip, such as why it was dismissed. */
  readonly hint?: ReactNode;
  readonly expandRef?: Ref<HTMLButtonElement>;
  readonly onExpand: () => void;
  /** On a narrow card, `children` move under the title so the title stays readable. */
  readonly stackOnNarrow?: boolean;
  readonly detail?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-label={label}
      className="@container min-w-0 rounded-lg border border-border bg-background px-2.5 py-1.5"
    >
      <div
        className={cn(
          "flex min-w-0 items-center gap-2 text-sm",
          stackOnNarrow && "flex-wrap justify-end @min-[28rem]:flex-nowrap",
        )}
      >
        <span
          className={cn(
            "flex min-w-0 flex-1 items-baseline gap-2",
            stackOnNarrow && "basis-full @min-[28rem]:basis-auto",
          )}
        >
          {idFacts ? (
            <CardIdLabel
              refLabel={refLabel}
              facts={idFacts}
              className="shrink-0 font-semibold tabular-nums text-muted-foreground"
            />
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  ref={expandRef}
                  type="button"
                  aria-expanded={false}
                  onClick={onExpand}
                  className={cn(headingButtonClass, "items-baseline gap-2")}
                />
              }
            >
              {idFacts ? null : (
                <span className="shrink-0 font-semibold tabular-nums text-muted-foreground">
                  {refLabel}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate">{title}</span>
              {outcome ? (
                <span className="max-w-[45%] shrink-0 truncate font-semibold">{outcome}</span>
              ) : null}
            </TooltipTrigger>
            <TooltipPopup side="top" className="max-w-96">
              <p>{title}</p>
              {outcome ? <p className="font-semibold">{outcome}</p> : null}
              {hint}
            </TooltipPopup>
          </Tooltip>
        </span>
        {children}
      </div>
      {detail}
    </section>
  );
}

/** The card's ref and title, in the primary color while the user can still act on it. */
export function ThreadCardHeading({
  refLabel,
  idFacts,
  title,
  editable,
}: {
  readonly refLabel: string;
  /** Set to explain the ref on hover and focus. */
  readonly idFacts?: CardIdFacts;
  readonly title: string;
  readonly editable: boolean;
}) {
  const refClass = cn(
    "shrink-0 text-sm font-semibold tabular-nums",
    editable ? "text-primary" : "text-muted-foreground",
  );
  return (
    <>
      {idFacts ? (
        <CardIdLabel refLabel={refLabel} facts={idFacts} className={refClass} />
      ) : (
        <span className={refClass}>{refLabel}</span>
      )}
      <h3 className="min-w-40 flex-1 text-sm font-medium leading-snug break-words">{title}</h3>
    </>
  );
}

/**
 * An agent item waiting on the user, or an expanded settled one: a left edge in the primary color
 * while it waits, a header whose heading collapses a settled card, and the kind's body.
 */
export function ThreadCard({
  id,
  quotedAs,
  attentionCard,
  label,
  waiting,
  heading,
  onCollapse,
  controls,
  meta,
  ref,
  children,
}: {
  readonly id: string | undefined;
  /** Lets the selection toolbar quote the card's text, as this source in this thread. */
  readonly quotedAs?: { readonly source: MessageId; readonly threadRef: ScopedThreadRef };
  /** Names the open item, so a notice about it can tell that the user sees it here. */
  readonly attentionCard?: AttentionCard | undefined;
  readonly label: string;
  readonly waiting: boolean;
  readonly heading: ReactNode;
  /** Set on an expanded settled card: the heading collapses it back to its line. */
  readonly onCollapse?: (() => void) | undefined;
  /** The header's right side, such as the status badge. */
  readonly controls?: ReactNode;
  /** A quiet line under the title, such as the age and links to related items. */
  readonly meta?: ReactNode;
  readonly ref?: Ref<HTMLElement> | undefined;
  readonly children?: ReactNode;
}) {
  return (
    <section
      id={id}
      data-attention-card={attentionCard}
      data-assistant-citation-source={quotedAs?.source}
      data-assistant-citation-environment={quotedAs?.threadRef.environmentId}
      data-assistant-citation-thread={quotedAs?.threadRef.threadId}
      ref={ref}
      aria-label={label}
      className={cn(
        "@container min-w-0 space-y-1.5 rounded-lg border border-border border-l-2 bg-background px-2.5 py-2",
        waiting ? "border-l-primary" : "border-l-border",
      )}
    >
      {/* Controls wrap below the title in a narrow pane rather than squeezing it to one letter. */}
      <header className="flex min-w-0 flex-wrap items-start gap-2">
        {onCollapse ? (
          <button
            type="button"
            aria-expanded
            onClick={onCollapse}
            className={cn(headingButtonClass, "items-start gap-2")}
          >
            {heading}
          </button>
        ) : (
          heading
        )}
        {controls}
      </header>
      {meta ? (
        // Hidden when every item in it renders nothing, such as an age that is not shown yet.
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 empty:hidden">{meta}</div>
      ) : null}
      {children}
    </section>
  );
}

/**
 * An optional note a card takes, such as why the user dismissed it: one field with Cancel and a
 * submit button. Escape closes it from the field or either button. With `submitOnEnter`, Enter
 * submits and Shift+Enter starts a new line.
 */
export function CardReasonForm({
  label,
  showLabel = false,
  value,
  maxLength,
  disabled,
  placeholder = "Why dismiss it? (optional)",
  submitLabel = "Save reason",
  submitOnEnter = false,
  onChange,
  onCancel,
  onSave,
  children,
}: {
  /** The field's accessible name, such as "Why T2 was dismissed". */
  readonly label: string;
  /** Shows `label` above the field, for a form with more than one field. */
  readonly showLabel?: boolean;
  readonly value: string;
  readonly maxLength?: number;
  readonly disabled: boolean;
  readonly placeholder?: string;
  readonly submitLabel?: string;
  readonly submitOnEnter?: boolean;
  readonly onChange: (value: string) => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
  /** More fields, between the main field and the buttons. */
  readonly children?: ReactNode;
}) {
  const fieldId = useId();
  const field = (
    <Textarea
      size="sm"
      {...(showLabel ? { id: fieldId } : { "aria-label": label })}
      placeholder={placeholder}
      value={value}
      {...(maxLength === undefined ? {} : { maxLength })}
      autoFocus
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (
          !submitOnEnter ||
          event.key !== "Enter" ||
          event.shiftKey ||
          event.nativeEvent.isComposing
        )
          return;
        event.preventDefault();
        event.currentTarget.form?.requestSubmit();
      }}
    />
  );
  return (
    <form
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) onSave();
      }}
      // On the form, so Escape closes it from the textarea, Cancel or Save alike.
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      {showLabel ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor={fieldId}>{label}</Label>
          {field}
        </div>
      ) : (
        field
      )}
      {children}
      <div className="flex justify-end gap-1">
        <Button size="xs" variant="ghost" type="button" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="xs" type="submit" disabled={disabled}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

/**
 * Scrolls the chat to the user's next message about this item, oldest first, wrapping after the
 * last; the message is marked briefly. Focus stays here, so pressing again goes on to the next.
 * Absent outside the timeline and when no loaded message speaks about the item.
 */
export function NextReferenceButton({
  item,
  refLabel,
  pointers,
}: {
  readonly item: ReferencedItem;
  /** The item's ref, such as Q2, QA1 or Weave. */
  readonly refLabel: string;
  /** Messages the item itself names, such as the one an agent recorded its outcome from. */
  readonly pointers?: ReadonlyArray<MessageId | undefined>;
}) {
  // Null outside the timeline, which has no messages at hand.
  const ctx: TimelineRowSharedState | null = use(TimelineRowCtx);
  const key = referencedItemKey(item);
  const [shown, setShown] = useState<{ readonly key: string; readonly position: number } | null>(
    null,
  );
  const threadRef = ctx?.threadRef ?? null;
  const references =
    ctx?.waitingReferences === undefined
      ? []
      : itemReferences({ ...ctx.waitingReferences, item, pointers: pointers ?? [] });
  if (threadRef === null || references.length === 0) return null;
  const count = references.length;
  const last = shown?.key === key && shown.position < count ? shown.position : null;
  const next = nextReferencePosition(last, count);
  const show = () => {
    const reference = references[next];
    if (reference === undefined) return;
    revealItemReference(threadRef, {
      label: refLabel,
      messageId: reference.messageId,
      ...(reference.target === "block" && item.kind === "question"
        ? { questionId: item.questionId }
        : {}),
    });
    setShown({ key, position: next });
  };
  return (
    <>
      <HelpButton
        help={`Show your message ${next + 1} of ${count} about ${refLabel} in the chat. Press again for the next one.`}
        aria-label={`Next reference, ${next + 1} of ${count}`}
        onClick={show}
      >
        <CornerDownRightIcon aria-hidden />
        <span className="tabular-nums">
          {next + 1}/{count}
        </span>
      </HelpButton>
      <span className="sr-only" aria-live="polite">
        {last === null ? "" : `Showing your message ${last + 1} of ${count} about ${refLabel}`}
      </span>
    </>
  );
}
