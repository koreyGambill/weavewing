import {
  APPROVAL_ANSWER_HELP,
  APPROVAL_DISCUSS_HELP,
  APPROVAL_KIND_COPY,
  APPROVAL_STATUS_COPY,
  approvalAnswers,
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  isOpenDiscussion,
  type ThreadApprovalStatus,
} from "@t3tools/client-runtime/state/thread-requests";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { ProviderApprovalDecision, ProviderApprovalOption } from "@t3tools/contracts";
import {
  EllipsisIcon,
  EyeIcon,
  HammerIcon,
  SquarePenIcon,
  TerminalIcon,
  TriangleAlertIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { type PendingApproval } from "../../session-logic";
import { CardStatusBadge, type CardBadgeVariant } from "../questions/QuestionStatusBadge";
import { CardReasonForm, HelpButton, ThreadCard } from "../questions/ThreadCardShell";
import { Button, InlineButton } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { composerFloatingLayerProps } from "./composerEventScope";

const APPROVAL_ICONS = {
  command: TerminalIcon,
  "file-change": SquarePenIcon,
  "file-read": EyeIcon,
  permission: WrenchIcon,
  "mcp-elicitation": HammerIcon,
} satisfies Record<PendingApproval["requestKind"], LucideIcon>;

const STATUS_VARIANTS = {
  waiting: "warning-outline",
  approved: "success-outline",
  "discussion-queued": "info-outline",
  discussing: "info-outline",
  discussed: "outline",
  declined: "outline",
  cancelled: "outline",
} satisfies Record<ThreadApprovalStatus, CardBadgeVariant>;

/** An approval's status chip, with what it means on hover; the same hue everywhere it shows. */
export function ApprovalStatusBadge({ status }: { readonly status: ThreadApprovalStatus }) {
  return <CardStatusBadge {...APPROVAL_STATUS_COPY[status]} variant={STATUS_VARIANTS[status]} />;
}

/**
 * One approval request: what it is, the agent's purpose, the full command, the provider's safety
 * note, and Approve, Discuss and Decline while it waits. Rarer answers sit in the overflow menu.
 */
export function ApprovalCard({
  approval,
  status,
  source,
  disabled = false,
  isResponding = false,
  onRespond,
}: {
  readonly approval: PendingApproval;
  readonly status: ThreadApprovalStatus;
  /** Who asked, such as a child thread's title, when it is not this thread's agent. */
  readonly source?: string | undefined;
  readonly disabled?: boolean;
  readonly isResponding?: boolean;
  /** Absent shows the card without actions, as for a viewer who cannot operate the thread. */
  /** A `Failure` result means the answer was refused, so a Discuss note is kept for another try. */
  readonly onRespond?:
    | ((
        decision: ProviderApprovalDecision,
        feedback?: string,
      ) => Promise<AtomCommandResult<unknown, unknown> | undefined>)
    | undefined;
}) {
  const presentation = APPROVAL_KIND_COPY[approval.requestKind];
  const KindIcon = APPROVAL_ICONS[approval.requestKind];
  const [discussNote, setDiscussNote] = useState<string | null>(null);
  // Remounting the form after a refused Discuss puts focus back in the note, which autofocuses.
  const [discussAttempt, setDiscussAttempt] = useState(0);
  // The form replaces the buttons, so closing it hands focus back to Discuss once it remounts.
  const refocusDiscuss = useRef(false);
  const discussButton = (node: HTMLButtonElement | null) => {
    if (node === null || !refocusDiscuss.current) return;
    refocusDiscuss.current = false;
    node.focus();
  };
  const live = approval.responseCapability === "live";
  const answerable = status === "waiting" && live && onRespond !== undefined;
  const blocked = disabled || isResponding;
  const { approve, decline, prominent, menu: menuOptions } = approvalAnswers(approval);
  const respond = (...answer: Parameters<NonNullable<typeof onRespond>>) => {
    if (!blocked) void onRespond?.(...answer);
  };
  const closeDiscuss = () => {
    refocusDiscuss.current = true;
    setDiscussNote(null);
  };
  const optionButton = (option: ProviderApprovalOption, primary = false) => (
    <HelpButton
      key={option.decision}
      help={option.warning ?? APPROVAL_ANSWER_HELP[option.decision] ?? option.label}
      variant={primary && !blocked ? "default" : "contrast-outline"}
      disabled={blocked}
      onClick={() => respond(option.decision)}
    >
      {option.warning ? <TriangleAlertIcon aria-hidden /> : null}
      {option.label}
    </HelpButton>
  );

  return (
    <ThreadCard
      id={undefined}
      label={source ? `${presentation.label} from ${source}` : presentation.label}
      waiting={status === "waiting" || isOpenDiscussion(status)}
      heading={
        <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
          <KindIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
          <h3 className="min-w-0 font-medium leading-snug break-words">
            {presentation.label}
            {source ? <span className="font-normal text-muted-foreground"> · {source}</span> : null}
          </h3>
        </div>
      }
      controls={<ApprovalStatusBadge status={status} />}
    >
      {approval.purpose ? (
        <p className="text-sm text-foreground select-text wrap-anywhere">{approval.purpose}</p>
      ) : null}
      <code
        aria-label={presentation.detailLabel}
        className="block max-h-40 min-w-0 overflow-auto rounded-md bg-muted/40 px-2 py-1 whitespace-pre-wrap font-mono text-xs leading-5 text-foreground select-text! wrap-anywhere [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        data-approval-detail="complete"
        tabIndex={0}
      >
        {approval.detail || presentation.label}
      </code>
      {approval.appName ? (
        <p className="text-xs text-muted-foreground wrap-anywhere">{approval.appName}</p>
      ) : null}
      {approval.reason ? (
        <p className="text-xs text-muted-foreground select-text wrap-anywhere">{approval.reason}</p>
      ) : null}
      {approval.fullAccessOverride ? (
        <Popover>
          <PopoverTrigger openOnHover render={<InlineButton tone="muted" />}>
            {FULL_ACCESS_OVERRIDE_QUESTION}
          </PopoverTrigger>
          <PopoverPopup
            aria-label={FULL_ACCESS_OVERRIDE_QUESTION}
            tooltipStyle
            side="top"
            className="max-w-[min(22rem,calc(100vw-2rem))] whitespace-normal"
          >
            {fullAccessOverrideExplanation(approval.fullAccessOverride)}
          </PopoverPopup>
        </Popover>
      ) : null}
      {status === "waiting" && !live ? (
        <p className="text-xs text-warning">
          Provider process is gone. Interrupt or restart the run to respond.
        </p>
      ) : null}
      {answerable && discussNote !== null ? (
        <CardReasonForm
          key={discussAttempt}
          label={`What to ask about this ${presentation.detailLabel.toLowerCase()}`}
          placeholder="What do you want to know? (optional)"
          submitLabel="Discuss"
          submitOnEnter
          value={discussNote}
          disabled={blocked}
          onChange={setDiscussNote}
          onCancel={closeDiscuss}
          onSave={async () => {
            if (blocked || onRespond === undefined) return;
            const note = discussNote.trim();
            const result = await onRespond("discuss", note === "" ? undefined : note);
            if (result?._tag === "Failure") setDiscussAttempt((attempt) => attempt + 1);
            else setDiscussNote(null);
          }}
        />
      ) : answerable ? (
        <div className="flex flex-wrap items-center gap-1">
          {approve ? optionButton(approve, true) : null}
          {approval.supportsDiscuss ? (
            <HelpButton
              help={APPROVAL_DISCUSS_HELP}
              ref={discussButton}
              disabled={blocked}
              onClick={() => setDiscussNote("")}
            >
              Discuss
            </HelpButton>
          ) : null}
          {decline ? optionButton(decline) : null}
          {prominent.map((option) => optionButton(option))}
          {menuOptions.length > 0 ? (
            <Menu>
              <MenuTrigger
                disabled={blocked}
                render={
                  <Button size="icon-xs" variant="ghost" aria-label="More approval options" />
                }
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup {...composerFloatingLayerProps} side="top" align="end" width="content">
                {menuOptions.map((option) => {
                  const item = (
                    <MenuItem
                      key={option.decision}
                      disabled={blocked}
                      aria-description={option.warning}
                      onClick={() => respond(option.decision)}
                    >
                      {option.warning ? (
                        <TriangleAlertIcon className="size-3 text-warning" />
                      ) : null}
                      <span className="min-w-0 whitespace-normal wrap-break-word">
                        {option.label}
                      </span>
                    </MenuItem>
                  );
                  return option.warning ? (
                    <Tooltip key={option.decision}>
                      <TooltipTrigger render={item} />
                      <TooltipPopup side="top">{option.warning}</TooltipPopup>
                    </Tooltip>
                  ) : (
                    item
                  );
                })}
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      ) : null}
    </ThreadCard>
  );
}
