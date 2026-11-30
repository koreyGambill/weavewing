import {
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  type ThreadApprovalStatus,
} from "@t3tools/client-runtime/state/thread-requests";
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

const APPROVAL_PRESENTATION = {
  command: { icon: TerminalIcon, label: "Command approval", detailLabel: "Command" },
  "file-change": { icon: SquarePenIcon, label: "File change approval", detailLabel: "File change" },
  "file-read": { icon: EyeIcon, label: "File read approval", detailLabel: "File to read" },
  permission: {
    icon: WrenchIcon,
    label: "App permission approval",
    detailLabel: "Permission request",
  },
  "mcp-elicitation": {
    icon: HammerIcon,
    label: "App access approval",
    detailLabel: "App access request",
  },
} satisfies Record<
  PendingApproval["requestKind"],
  { icon: LucideIcon; label: string; detailLabel: string }
>;

const STATUS = {
  waiting: {
    label: "Waiting",
    variant: "warning-outline",
    help: "The agent is paused until you answer.",
  },
  approved: { label: "Approved", variant: "success-outline", help: "You approved this." },
  discussing: {
    label: "Discussing",
    variant: "info-outline",
    help: "It did not run. The agent was asked to explain it and to ask again if it still needs it.",
  },
  discussed: {
    label: "Discussed",
    variant: "outline",
    help: "It did not run. You asked the agent to explain it instead.",
  },
  declined: {
    label: "Declined",
    variant: "outline",
    help: "You declined this, so it did not run.",
  },
  cancelled: {
    label: "Cancelled",
    variant: "outline",
    help: "Closed without an answer, so it did not run.",
  },
} satisfies Record<
  ThreadApprovalStatus,
  { readonly label: string; readonly variant: CardBadgeVariant; readonly help: string }
>;

const DEFAULT_APPROVAL_OPTIONS: ReadonlyArray<ProviderApprovalOption> = [
  { decision: "accept", label: "Approve" },
  { decision: "decline", label: "Decline" },
  { decision: "acceptForSession", label: "Always allow this session" },
  { decision: "cancel", label: "Cancel" },
];

const HELP: Partial<Record<ProviderApprovalDecision, string>> = {
  accept: "Let the agent do this once.",
  decline: "Refuse it. The agent carries on without it.",
};
const DISCUSS_HELP =
  "Ask the agent to explain this before you decide. It does not run, and the agent asks again if it still needs it.";

/** An approval's status chip, with what it means on hover; the same hue everywhere it shows. */
export function ApprovalStatusBadge({ status }: { readonly status: ThreadApprovalStatus }) {
  return <CardStatusBadge {...STATUS[status]} />;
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
  readonly onRespond?:
    | ((decision: ProviderApprovalDecision, feedback?: string) => Promise<unknown>)
    | undefined;
}) {
  const presentation = APPROVAL_PRESENTATION[approval.requestKind];
  const [discussNote, setDiscussNote] = useState<string | null>(null);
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
  const options = approval.options ?? DEFAULT_APPROVAL_OPTIONS;
  const isButton = (option: ProviderApprovalOption) =>
    option.decision === "accept" || option.decision === "decline" || option.prominent === true;
  const approve = options.find((option) => option.decision === "accept");
  const decline = options.find((option) => option.decision === "decline");
  const prominent = options.filter(
    (option) => option.prominent === true && option !== approve && option !== decline,
  );
  const menuOptions = options.filter((option) => !isButton(option));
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
      help={option.warning ?? HELP[option.decision] ?? option.label}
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
      waiting={status === "waiting" || status === "discussing"}
      heading={
        <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
          <presentation.icon aria-hidden className="size-4 shrink-0 text-icon-muted" />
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
          label={`What to ask about this ${presentation.detailLabel.toLowerCase()}`}
          placeholder="What do you want to know? (optional)"
          submitLabel="Discuss"
          submitOnEnter
          value={discussNote}
          disabled={blocked}
          onChange={setDiscussNote}
          onCancel={closeDiscuss}
          onSave={() => {
            const note = discussNote.trim();
            respond("discuss", note === "" ? undefined : note);
            setDiscussNote(null);
          }}
        />
      ) : answerable ? (
        <div className="flex flex-wrap items-center gap-1">
          {approve ? optionButton(approve, true) : null}
          {approval.supportsDiscuss ? (
            <HelpButton
              help={DISCUSS_HELP}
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
