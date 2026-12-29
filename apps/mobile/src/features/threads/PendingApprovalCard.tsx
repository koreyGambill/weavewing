import type { ProviderApprovalDecision, RuntimeRequestId } from "@weave/contracts";
import {
  approvalAnswerHelp,
  approvalGrantNotes,
  approvalStatusHelp,
  APPROVAL_DISCUSS_HELP,
  APPROVAL_KIND_COPY,
  APPROVAL_STATUS_COPY,
  approvalAnswers,
  type ApprovalAnswer,
  type ApprovalOffers,
  type ApprovalResponder,
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  type ThreadApprovalStatus,
} from "@weave/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { useState } from "react";
import { Pressable, View, type LayoutChangeEvent } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ControlPill } from "../../components/ui/ControlPill";
import { Menu } from "../../components/ui/Menu";
import { useLargeText } from "../../components/ui/useLargeText";
import { cn } from "../../lib/cn";
import type { PendingApproval } from "../../lib/threadActivity";
import { useChatFormField } from "./chatFormField";

export interface PendingApprovalCardProps {
  readonly canOperateThread: boolean;
  readonly approval: PendingApproval;
  /** Answers show only while it waits; a discussed one stays in view while the agent explains it. */
  readonly status: ThreadApprovalStatus;
  /** Who asked, such as a child thread's title, when it is not this thread's agent. */
  readonly source?: string;
  readonly respondingApprovalId: RuntimeRequestId | null;
  /** A `Failure` result means the answer was refused, so a Discuss note is kept for another try. */
  readonly onRespond: ApprovalResponder;
  /** Where the answers end, measured from the top of the card. */
  readonly onAnswersLayout?: (end: number) => void;
  /** Tells the screen the Discuss box holds the keyboard, as other cards' inputs do. */
  readonly onInputFocusChange?: (focused: boolean) => void;
}

const KIND_ICONS = {
  command: { ios: "terminal", android: "terminal" },
  "file-change": { ios: "square.and.pencil", android: "edit" },
  "file-read": { ios: "eye", android: "visibility" },
  permission: { ios: "wrench", android: "build" },
  "mcp-elicitation": { ios: "hammer", android: "construction" },
} satisfies Record<PendingApproval["requestKind"], AppSymbolName>;

// The same hues as question status chips: amber waits on you, sky is in conversation.
const STATUS_TONES = {
  waiting: { pill: "bg-adaptive-amber-500-a12-a16", text: "text-adaptive-amber-700-300" },
  approved: { pill: "bg-adaptive-emerald-500-a12-a16", text: "text-adaptive-emerald-700-300" },
  "always-allowed": {
    pill: "bg-adaptive-emerald-500-a12-a16",
    text: "text-adaptive-emerald-700-300",
  },
  "command-allowed": {
    pill: "bg-adaptive-emerald-500-a12-a16",
    text: "text-adaptive-emerald-700-300",
  },
  "allowed-earlier": {
    pill: "bg-adaptive-emerald-500-a12-a16",
    text: "text-adaptive-emerald-700-300",
  },
  "discussion-queued": { pill: "bg-adaptive-sky-500-a12-a16", text: "text-adaptive-sky-700-300" },
  discussing: { pill: "bg-adaptive-sky-500-a12-a16", text: "text-adaptive-sky-700-300" },
  discussed: { pill: "bg-subtle", text: "text-foreground-secondary" },
  declined: { pill: "bg-subtle", text: "text-foreground-muted" },
  cancelled: { pill: "bg-subtle", text: "text-foreground-muted" },
} satisfies Record<ThreadApprovalStatus, { readonly pill: string; readonly text: string }>;

/** An approval's status chip, which reads out what the status means. */
export function ApprovalStatusChip({
  status,
  offers,
}: {
  readonly status: ThreadApprovalStatus;
  /** What the card offered, which says what a standing answer allowed. */
  readonly offers?: ApprovalOffers | undefined;
}) {
  const tone = STATUS_TONES[status];
  const copy = APPROVAL_STATUS_COPY[status];
  return (
    <View
      accessible
      accessibilityLabel={`${copy.label}. ${approvalStatusHelp(status, offers)}`}
      className={cn("shrink-0 rounded-full px-2.5 py-1", tone.pill)}
    >
      <Text className={cn("font-weave-bold text-2xs", tone.text)}>{copy.label}</Text>
    </View>
  );
}

/**
 * One approval: what it is, its status, the agent's purpose, the full command, the provider's
 * safety note, and Approve, Discuss and Decline while it waits. Rarer answers sit in the
 * overflow menu.
 */
export function PendingApprovalCard(props: PendingApprovalCardProps) {
  const { approval } = props;
  const largeText = useLargeText();
  const kind = APPROVAL_KIND_COPY[approval.requestKind];
  const { approve, decline, prominent, menu } = approvalAnswers(approval);
  const warnings = [approve, decline, ...prominent, ...menu].flatMap((option) =>
    option?.warning ? [option.warning] : [],
  );
  const live = approval.responseCapability === "live";
  const waiting = props.status === "waiting";
  const answerable = waiting && live && props.canOperateThread;
  const blocked = !answerable || props.respondingApprovalId === approval.requestId;
  const [explanationOpen, setExplanationOpen] = useState(false);
  const [discussNote, setDiscussNote] = useState<string | null>(null);
  const form = useChatFormField(answerable && discussNote !== null);
  const measureAnswers = ({ nativeEvent: { layout } }: LayoutChangeEvent) =>
    props.onAnswersLayout?.(layout.y + layout.height);
  const [refusal, setRefusal] = useState<string | null>(null);
  const respond = async (
    decision: ProviderApprovalDecision,
    feedback?: string,
    repeat?: boolean,
  ) => {
    if (blocked) return;
    setRefusal(null);
    const result = repeat
      ? await props.onRespond(approval.requestId, decision, feedback, true)
      : await props.onRespond(approval.requestId, decision, feedback);
    if (result?._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setRefusal(
        failure instanceof Error ? failure.message : "Failed to submit approval decision.",
      );
    }
    return result;
  };
  const optionButton = (option: ApprovalAnswer, primary = false) => (
    <Button
      key={option.label}
      label={option.label}
      accessibilityHint={approvalAnswerHelp(option)}
      icon={option.warning ? { ios: "exclamationmark.triangle", android: "error" } : undefined}
      tone={primary ? "primary" : "outline"}
      size="compact"
      disabled={blocked}
      onPress={() => void respond(option.decision, undefined, option.repeat)}
    />
  );

  return (
    <View
      accessibilityLabel={props.source ? `${kind.label} from ${props.source}` : kind.label}
      className="gap-2.5 rounded-[20px] border border-border bg-card-alt p-4"
    >
      <View className={cn("flex-row items-center gap-2", largeText && "flex-wrap")}>
        <SymbolView
          name={KIND_ICONS[approval.requestKind]}
          size={16}
          tintColorClassName="accent-icon-muted"
        />
        <Text
          accessibilityRole="header"
          className={cn("min-w-0 font-weave-bold text-sm", largeText ? "grow basis-4/5" : "flex-1")}
        >
          <Text className="text-foreground">{kind.label}</Text>
          {props.source ? (
            <Text className="font-sans text-foreground-muted"> · {props.source}</Text>
          ) : null}
        </Text>
        <ApprovalStatusChip status={props.status} />
      </View>
      {approval.purpose ? (
        <Text selectable className="font-sans text-sm leading-normal text-foreground">
          {approval.purpose}
        </Text>
      ) : null}
      <Text
        selectable
        accessibilityLabel={`${kind.detailLabel}: ${approval.detail || kind.label}`}
        className="rounded-xl bg-subtle px-3 py-2 font-mono text-xs leading-5 text-foreground"
      >
        {approval.detail || kind.label}
      </Text>
      {answerable
        ? approvalGrantNotes(approval).map(({ label, text }) => (
            <Text
              key={text}
              selectable
              className="font-sans text-xs leading-normal text-foreground-muted"
            >
              {label ? <Text className="font-weave-medium">{label}: </Text> : null}
              {text}
            </Text>
          ))
        : null}
      {approval.appName ? (
        <Text className="font-sans text-xs text-foreground-muted">{approval.appName}</Text>
      ) : null}
      {approval.reason ? (
        <Text selectable className="font-sans text-xs leading-normal text-foreground-muted">
          {approval.reason}
        </Text>
      ) : null}
      {approval.fullAccessOverride ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: explanationOpen }}
          hitSlop={8}
          onPress={() => setExplanationOpen((open) => !open)}
        >
          <Text className="font-weave-bold text-xs text-foreground-secondary underline">
            {FULL_ACCESS_OVERRIDE_QUESTION}
          </Text>
          {explanationOpen ? (
            <Text className="mt-1 font-sans text-xs leading-normal text-foreground-muted">
              {fullAccessOverrideExplanation(approval.fullAccessOverride)}
            </Text>
          ) : null}
        </Pressable>
      ) : null}
      {warnings.map((warning) => (
        <Text key={warning} className="font-sans text-xs leading-normal text-warning-foreground">
          {warning}
        </Text>
      ))}
      {waiting && !live ? (
        <Text className="font-sans text-sm leading-5 text-warning-foreground">
          Provider process is gone. Interrupt or restart the run to respond.
        </Text>
      ) : null}
      {answerable && discussNote !== null ? (
        <View className="gap-2" onLayout={measureAnswers}>
          <TextInput
            accessibilityLabel={`What to ask about this ${kind.detailLabel.toLowerCase()}`}
            placeholder="What do you want to know? (optional)"
            value={discussNote}
            editable={!blocked}
            autoFocus
            multiline
            className="min-h-12 rounded-2xl border border-border bg-input px-3.5 py-3 font-sans text-sm text-foreground"
            onChangeText={setDiscussNote}
            onFocus={() => {
              form.field.onFocus();
              props.onInputFocusChange?.(true);
            }}
            onBlur={() => {
              form.field.onBlur();
              props.onInputFocusChange?.(false);
            }}
          />
          <View className="flex-row flex-wrap items-center gap-2" {...form.actions}>
            <Button
              label="Discuss"
              accessibilityHint={APPROVAL_DISCUSS_HELP}
              tone="primary"
              size="compact"
              disabled={blocked}
              onPress={async () => {
                if (blocked) return;
                const note = discussNote.trim();
                const result = await respond("discuss", note === "" ? undefined : note);
                if (result?._tag !== "Failure") setDiscussNote(null);
              }}
            />
            <Button
              label="Cancel"
              tone="outline"
              size="compact"
              disabled={blocked}
              onPress={() => setDiscussNote(null)}
            />
          </View>
        </View>
      ) : answerable ? (
        <View className="flex-row flex-wrap items-center gap-2" onLayout={measureAnswers}>
          {approve ? optionButton(approve, true) : null}
          {approval.supportsDiscuss ? (
            <Button
              label="Discuss"
              accessibilityHint={APPROVAL_DISCUSS_HELP}
              tone="outline"
              size="compact"
              disabled={blocked}
              onPress={() => setDiscussNote("")}
            />
          ) : null}
          {decline ? optionButton(decline) : null}
          {prominent.map((option) => optionButton(option))}
          {menu.length > 0 ? (
            <Menu
              accessible
              accessibilityRole="button"
              accessibilityLabel="More approval options"
              actions={menu.map((option) => ({
                id: option.decision,
                title: option.label,
                ...(option.warning ? { subtitle: option.warning } : {}),
              }))}
              onPressAction={({ nativeEvent }) => {
                const option = menu.find((candidate) => candidate.decision === nativeEvent.event);
                if (option) void respond(option.decision);
              }}
            >
              <ControlPill
                icon="ellipsis"
                className="border border-foreground/20"
                accessibilityLabel="More approval options"
                disabled={blocked}
              />
            </Menu>
          ) : null}
        </View>
      ) : null}
      {refusal !== null ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="font-sans text-sm text-danger-foreground"
        >
          {refusal}
        </Text>
      ) : null}
      {waiting && !props.canOperateThread ? (
        <Text className="font-sans text-xs text-foreground-muted">
          This connection cannot respond to approvals.
        </Text>
      ) : null}
    </View>
  );
}
