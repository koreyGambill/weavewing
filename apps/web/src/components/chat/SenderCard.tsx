import { MessageReactionChip } from "./MessageReactionChip";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { useState } from "react";
import {
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
  type TurnOrigin,
} from "@weave/contracts";
import { ChevronRightIcon, HourglassIcon, MessageSquareIcon, SettingsIcon } from "lucide-react";
import { senderCardDetails } from "@weave/client-runtime/user-message";
import { resolveThreadGlyph } from "@weave/client-runtime/thread-glyphs";
import { ThreadContextChip, useMessageThreadMetadata } from "../ThreadContextChip";
import { useServerConfigs } from "../../state/entities";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "../../lib/utils";
import { WorkLogRow } from "./WorkLog";
import { TimelineRowTimestamp } from "./TimelineRowParts";
import type { TimestampFormat } from "@weave/contracts/settings";
import { findRevealRef } from "./markdownFindContext";

const stopRowToggle = (event: { stopPropagation: () => void }) => event.stopPropagation();

export function SenderCard(props: {
  readonly origin: Exclude<TurnOrigin, { kind: "user" }>;
  /** The thread that received the message; decides whether the sender is its child. */
  readonly threadRef: ScopedThreadRef | null;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly text?: string;
  readonly summary?: string | undefined;
  readonly createdAt?: string;
  readonly timestampFormat?: TimestampFormat;
  readonly queued?: boolean;
  readonly reaction?:
    | import("@weave/client-runtime/state/message-reactions").InputMessageReaction
    | undefined;
  readonly children: ReactNode;
}) {
  const sender = "threadId" in props.origin ? props.origin : null;
  const { shell, title, parent } = useMessageThreadMetadata(sender);
  const serverConfigs = useServerConfigs();
  const summariesOn =
    props.threadRef === null ||
    serverConfigs.get(props.threadRef.environmentId)?.settings.incomingCardSummaries !== false;
  const details = senderCardDetails(
    props.origin,
    props.text ?? "",
    props.threadRef,
    parent,
    summariesOn ? props.summary : undefined,
  );
  const name = sender ? title : details.name;
  const heading = [details.label, name].filter(Boolean).join(" ");
  const glyph = sender ? resolveThreadGlyph(sender.threadId, shell?.glyphSeed) : null;
  const Icon = sender
    ? MessageSquareIcon
    : props.origin.kind === "wake"
      ? HourglassIcon
      : SettingsIcon;
  const [expanded, setExpanded] = useState(false);
  const revealRef = findRevealRef(() => setExpanded(true));
  const toggle = () => setExpanded(!expanded);
  const accent: CSSProperties = {
    borderInlineStartColor: glyph
      ? `light-dark(${glyph.lightColor}, ${glyph.color})`
      : "var(--border)",
  };
  return (
    <div className="@container/sender w-full min-w-0">
      <WorkLogRow
        role="button"
        tabIndex={0}
        aria-label={[heading, details.preview].filter(Boolean).join(": ")}
        aria-expanded={expanded}
        onClick={toggle}
        onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
          if (
            event.target === event.currentTarget &&
            (event.key === "Enter" || event.key === " ")
          ) {
            event.preventDefault();
            toggle();
          }
        }}
        icon={
          <Tooltip>
            <TooltipTrigger render={<span className="flex" />}>
              <Icon aria-hidden className="size-4 text-icon-muted" />
            </TooltipTrigger>
            <TooltipPopup side="top">{heading}</TooltipPopup>
          </Tooltip>
        }
        label={
          <span className="flex h-lh min-w-0 items-center gap-x-1 overflow-hidden text-foreground/80">
            <span className="flex min-w-0 max-w-full items-center gap-1">
              {/* In a narrow row the name stands alone; without a name the label is the sender. */}
              <span
                className={cn(
                  "min-w-0 truncate",
                  !sender && details.name && "@max-[36rem]/sender:hidden",
                )}
              >
                {details.label}
              </span>
              {sender ? (
                <span
                  className="flex min-w-14 max-w-40 shrink-[100000] @max-[24rem]/sender:min-w-5 @max-[24rem]/sender:max-w-24"
                  onClick={stopRowToggle}
                  onKeyDown={stopRowToggle}
                >
                  <ThreadContextChip
                    record={{
                      environmentId: sender.environmentId,
                      threadId: sender.threadId,
                      title,
                    }}
                    icon="thread"
                    onOpenThread={props.onOpenThread}
                  />
                </span>
              ) : details.name ? (
                <span className="min-w-14 max-w-40 shrink-[100000] truncate @max-[24rem]/sender:min-w-5 @max-[24rem]/sender:max-w-24">
                  {details.name}
                </span>
              ) : null}
            </span>
            {details.preview ? (
              <span
                className={cn(
                  "flex-1 basis-0 truncate text-muted-foreground",
                  sender ? "min-w-[25%]" : "min-w-[50%] @max-[24rem]/sender:min-w-[72%]",
                )}
              >
                · {details.preview}
              </span>
            ) : null}
          </span>
        }
        trailing={
          <>
            <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden>
              <ChevronRightIcon
                className={cn(
                  "size-3 shrink-0 text-icon-muted opacity-70 transition-transform duration-200",
                  expanded && "rotate-90",
                )}
              />
            </span>
            {props.createdAt ? (
              <TimelineRowTimestamp
                createdAt={props.createdAt}
                timestampFormat={props.timestampFormat ?? "locale"}
                alwaysVisible
                className="@max-[24rem]/sender:hidden"
              />
            ) : null}
            <MessageReactionChip reaction={props.reaction} />
          </>
        }
      />
      <div
        ref={revealRef}
        hidden={!expanded}
        data-thread-find-text="true"
        data-thread-find-fold={!expanded ? "" : undefined}
      >
        <section
          aria-label={heading}
          data-sender-card={props.origin.kind}
          className={cn(
            "ms-7 mt-0.5 mb-1.5 min-w-0 border-s-2 ps-3 text-sm text-foreground wrap-anywhere",
            props.queued && "border-dashed",
          )}
          style={accent}
        >
          {props.children}
        </section>
      </div>
    </div>
  );
}
