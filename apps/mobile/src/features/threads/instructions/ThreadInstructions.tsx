import { useAtomValue } from "@effect/atom-react";
import { DECISION_STATE_LABEL } from "@weave/client-runtime/decisions";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  type Decision,
  type ScopedThreadRef,
  type ThreadRecordEntry,
} from "@weave/contracts";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { decisionsList } from "../../../state/decisions";
import { useThreadShell } from "../../../state/entities";
import { useEnvironmentQuery } from "../../../state/query";
import { useEnvironmentScope } from "../../../state/session";
import {
  threadRecordRead,
  threadRecordRetire,
  threadRecordRevise,
} from "../../../state/thread-record";
import { useAtomCommand } from "../../../state/use-atom-command";
import { AwaitingDecisionCard, SettledDecisionRow } from "../decisions/DecisionCard";
import { useRecordEntries } from "./useRecordEntries";

const COMMAND_OPTIONS = { reportFailure: false } as const;

const untilDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const RECORD_KIND_LABEL: Record<ThreadRecordEntry["kind"], string> = {
  instruction: "Standing instruction",
  decision: "Decision",
};

/**
 * The thread's standing instructions and decisions: what applies now, what an agent proposed for
 * the user to review, and on request what no longer applies. Proposals wait here quietly; nothing
 * outside counts them as waiting on the user.
 */
export function ThreadInstructions(props: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = props.threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const decisions = useEnvironmentQuery(
    canRead ? decisionsList({ environmentId, input: { threadId } }) : null,
  );
  const record = useRecordEntries(props.threadRef, canRead);
  const shell = useThreadShell(props.threadRef);
  const recordDrafts = shell?.recordDraftCount ?? 0;
  const pendingDecisions = shell?.pendingDecisionCount ?? 0;
  // The summary streams; when its counts move, reread now so a new or resolved item shows at once.
  const counted = useRef({ drafts: recordDrafts, decisions: pendingDecisions });
  const rereadChanged = useEffectEvent((drafts: number, pending: number) => {
    const previous = counted.current;
    counted.current = { drafts, decisions: pending };
    if (previous.drafts !== drafts) record.refresh();
    if (previous.decisions !== pending) decisions.refresh();
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- rereads the record and decisions when the streamed summary counts change, since the record query does not poll
  useEffect(() => {
    rereadChanged(recordDrafts, pendingDecisions);
  }, [recordDrafts, pendingDecisions]);
  const [showHistory, setShowHistory] = useState(false);

  if (!canRead) {
    return (
      <Text className="px-1 font-sans text-sm text-foreground-secondary">
        This connection cannot read this thread's instructions.
      </Text>
    );
  }

  const all = decisions.data?.decisions ?? [];
  const confirmed = all.filter(({ state }) => state === "confirmed");
  const awaiting = all.filter(({ state }) => state === "awaiting");
  const past = all.filter(({ state }) => state !== "confirmed" && state !== "awaiting");
  const drafts = record.proposals;
  const unloaded = record.hasMore ? Math.max(0, recordDrafts - drafts.length) : 0;
  const error = decisions.error ?? record.error;
  const loading =
    (decisions.isPending && decisions.data === null) ||
    (record.isPending && record.active.length === 0 && drafts.length === 0);
  const inForceEmpty = confirmed.length === 0 && record.active.length === 0;
  const refreshDecisions = decisions.refresh;

  return (
    <View className="gap-4">
      {error === null ? null : (
        <View className="items-start gap-2 px-1">
          <Text selectable className="text-sm text-danger-foreground">
            Could not load instructions. {error}
          </Text>
          <Button
            label="Try again"
            size="compact"
            onPress={() => {
              decisions.refresh();
              record.refresh();
            }}
          />
        </View>
      )}
      <Section title="In force">
        {confirmed.map((decision) => (
          <SettledDecisionRow
            key={decision.id}
            decision={decision}
            recordedAs={undefined}
            threadRef={props.threadRef}
            onChanged={refreshDecisions}
          />
        ))}
        {record.active.map((entry) => (
          <RecordEntryRow
            key={`${entry.id}:${entry.revision}`}
            entry={entry}
            threadRef={props.threadRef}
            onChanged={record.refresh}
          />
        ))}
        {loading ? (
          <Text className="px-1 font-sans text-sm text-foreground-secondary">Loading…</Text>
        ) : inForceEmpty && error === null ? (
          <Text className="px-1 font-sans text-sm text-foreground-secondary">
            No standing instructions or decisions apply to this thread.
          </Text>
        ) : null}
      </Section>
      {awaiting.length === 0 && drafts.length === 0 && unloaded === 0 ? null : (
        <Section title="Proposed">
          {awaiting.map((decision) => (
            <AwaitingDecisionCard
              key={`${decision.id}:${decision.updatedAt}`}
              decision={decision}
              scopes={decisions.data?.scopes ?? []}
              replaces={decisions.data?.replaced.find(({ id }) => id === decision.replaces)}
              threadRef={props.threadRef}
              onChanged={refreshDecisions}
            />
          ))}
          {drafts.map((entry) => (
            <RecordDraftCard
              key={`${entry.id}:${entry.revision}`}
              entry={entry}
              threadRef={props.threadRef}
              onChanged={record.refresh}
            />
          ))}
        </Section>
      )}
      {record.hasMore ? (
        <View className="items-start gap-2 px-1">
          {unloaded > 0 ? (
            <Text className="font-sans text-xs text-foreground-muted">
              {unloaded} more {unloaded === 1 ? "draft" : "drafts"} not loaded yet.
            </Text>
          ) : null}
          <Button
            label="Load more"
            accessibilityLabel={
              unloaded > 0
                ? `Load more drafts, ${unloaded} not loaded yet`
                : "Load more of the thread record"
            }
            size="compact"
            tone="secondary"
            loading={record.isPending}
            disabled={record.isPending}
            onPress={record.loadMore}
          />
        </View>
      ) : null}
      <View className="items-start">
        <Button
          label={showHistory ? "Hide history" : "Show history"}
          size="compact"
          tone="text"
          accessibilityHint="Lists instructions and decisions that were replaced, withdrawn, discarded or expired"
          onPress={() => setShowHistory(!showHistory)}
        />
      </View>
      {showHistory ? (
        <InstructionHistory
          threadRef={props.threadRef}
          decisions={past}
          onDecisionsChanged={refreshDecisions}
        />
      ) : null}
    </View>
  );
}

function Section(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <View className="gap-1">
      <Text
        accessibilityRole="header"
        className="px-1 font-weave-bold text-xs text-foreground-muted"
      >
        {props.title}
      </Text>
      {props.children}
    </View>
  );
}

/** Read only once the user asks for history, since it reaches past what applies now. */
function InstructionHistory(props: {
  readonly threadRef: ScopedThreadRef;
  readonly decisions: ReadonlyArray<Decision>;
  readonly onDecisionsChanged: () => void;
}) {
  const { environmentId, threadId } = props.threadRef;
  const retired = useEnvironmentQuery(
    threadRecordRead({ environmentId, input: { threadId, view: "retired" } }),
  );
  const expired = useEnvironmentQuery(
    threadRecordRead({ environmentId, input: { threadId, view: "expired" } }),
  );
  const entries = [...(retired.data?.entries ?? []), ...(expired.data?.entries ?? [])].sort(
    (a, b) => b.writtenAt.localeCompare(a.writtenAt),
  );
  const more = (retired.data?.next ?? null) !== null || (expired.data?.next ?? null) !== null;
  const error = retired.error ?? expired.error;
  const loading =
    (retired.isPending && retired.data === null) || (expired.isPending && expired.data === null);
  return (
    <Section title="History">
      {props.decisions.map((decision) => (
        <SettledDecisionRow
          key={decision.id}
          decision={decision}
          recordedAs={undefined}
          threadRef={props.threadRef}
          onChanged={props.onDecisionsChanged}
        />
      ))}
      {entries.map((entry) => (
        <RecordEntryRow
          key={`${entry.id}:${entry.revision}`}
          entry={entry}
          threadRef={props.threadRef}
        />
      ))}
      {error === null ? null : (
        <Text selectable className="px-1 text-sm text-danger-foreground">
          Could not load the record's history. {error}
        </Text>
      )}
      {loading ? (
        <Text className="px-1 font-sans text-sm text-foreground-secondary">Loading…</Text>
      ) : props.decisions.length === 0 && entries.length === 0 && error === null ? (
        <Text className="px-1 font-sans text-sm text-foreground-secondary">No history yet.</Text>
      ) : null}
      {more ? (
        <Text className="px-1 font-sans text-xs text-foreground-muted">
          Older record history is on the desktop or web app.
        </Text>
      ) : null}
    </Section>
  );
}

/** Alerts a command's failure; true when the command succeeded. */
function settled(title: string, result: AtomCommandResult<unknown, unknown>): boolean {
  if (result._tag === "Success") return true;
  if (!isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    Dialog.alert(title, error instanceof Error ? error.message : "Try again.");
  }
  return false;
}

function recordEntryStatus(entry: ThreadRecordEntry): string {
  if (entry.state === "expired") return "Expired";
  if (entry.state === "retired") {
    return entry.retiredAs === "discarded" ? "Discarded" : DECISION_STATE_LABEL.withdrawn;
  }
  return entry.until === undefined
    ? `Applies to ${entry.appliesTo}`
    : `Applies to ${entry.appliesTo} until ${untilDate.format(new Date(entry.until))}`;
}

/**
 * A thread-record entry in one quiet row that expands to its full text. An entry in force offers
 * Withdraw, after a confirmation, when `onChanged` is given; past entries are read-only.
 */
function RecordEntryRow(props: {
  readonly entry: ThreadRecordEntry;
  readonly threadRef: ScopedThreadRef;
  readonly onChanged?: () => void;
}) {
  const { entry } = props;
  const { environmentId, threadId } = props.threadRef;
  const canRetire = useAtomValue(threadRecordRetire.permissionAtom(environmentId));
  const retire = useAtomCommand(threadRecordRetire, COMMAND_OPTIONS);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const status = recordEntryStatus(entry);
  const onChanged = props.onChanged;
  const withdraw = () => {
    if (busy || onChanged === undefined) return;
    Dialog.confirm({
      title: `Withdraw “${entry.label}”?`,
      message: "Agents stop following it from their next turn.",
      confirmText: "Withdraw",
      destructive: true,
      onConfirm: () => {
        setBusy(true);
        void retire({
          environmentId,
          input: { threadId, id: entry.id, expectedRevision: entry.revision },
        }).then((result) => {
          setBusy(false);
          if (settled("Could not withdraw the instruction", result)) onChanged();
        });
      },
    });
  };
  return (
    <View className="mb-3 flex-row items-center gap-2 rounded-2xl border border-border bg-card-alt px-3.5 py-2.5">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${RECORD_KIND_LABEL[entry.kind]}: ${entry.label}. ${entry.text}. ${status}`}
        accessibilityHint={expanded ? "Shows one line" : "Shows the whole text"}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 active:opacity-70"
      >
        <Text
          numberOfLines={expanded ? undefined : 1}
          className="font-weave-medium text-sm text-foreground-secondary"
        >
          <Text className="font-weave-bold text-foreground-muted">{entry.label} </Text>
          {entry.text}
        </Text>
        <Text
          numberOfLines={expanded ? undefined : 1}
          className="font-sans text-xs text-foreground-muted"
        >
          {`${RECORD_KIND_LABEL[entry.kind]} · ${status}`}
        </Text>
      </Pressable>
      {entry.state === "active" && onChanged !== undefined && canRetire ? (
        <Button
          label="Withdraw"
          size="compact"
          accessibilityLabel={`Withdraw ${entry.label}`}
          accessibilityHint="Asks first; agents stop following it from their next turn."
          disabled={busy}
          onPress={withdraw}
        />
      ) : null}
    </View>
  );
}

/** An agent's thread-record proposal: Confirm keeps its wording, Reject retires it. */
function RecordDraftCard(props: {
  readonly entry: ThreadRecordEntry;
  readonly threadRef: ScopedThreadRef;
  readonly onChanged: () => void;
}) {
  const { entry } = props;
  const { environmentId, threadId } = props.threadRef;
  const canRevise = useAtomValue(threadRecordRevise.permissionAtom(environmentId));
  const canRetire = useAtomValue(threadRecordRetire.permissionAtom(environmentId));
  const revise = useAtomCommand(threadRecordRevise, COMMAND_OPTIONS);
  const retire = useAtomCommand(threadRecordRetire, COMMAND_OPTIONS);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const target = { threadId, id: entry.id, expectedRevision: entry.revision };
  const { kind, label, text, appliesTo, until, source } = entry;
  const draft = {
    kind,
    label,
    text,
    appliesTo,
    ...(until === undefined ? {} : { until }),
    ...(source === undefined ? {} : { source }),
  };

  async function run(title: string, action: () => Promise<AtomCommandResult<unknown, unknown>>) {
    if (busy) return;
    setBusy(true);
    const ok = settled(title, await action());
    setBusy(false);
    if (ok) props.onChanged();
  }

  return (
    <View
      accessibilityLabel={`Proposed ${RECORD_KIND_LABEL[kind].toLowerCase()}: ${label}`}
      className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4"
    >
      <View className="gap-0.5">
        <Text className="font-weave-bold text-base text-foreground">
          <Text className="text-foreground-muted">{RECORD_KIND_LABEL[kind]} </Text>
          {label}
        </Text>
        <Text className="font-sans text-xs text-foreground-muted">Applies to {appliesTo}</Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={expanded ? "Show less" : "Show the full text"}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
      >
        <Text
          selectable={expanded}
          className="font-sans text-sm text-foreground"
          numberOfLines={expanded ? undefined : 4}
        >
          {text}
        </Text>
      </Pressable>
      <View className="flex-row flex-wrap gap-2">
        <Button
          label="Confirm"
          size="compact"
          disabled={busy || !canRevise}
          onPress={() =>
            void run("Could not confirm the draft", () =>
              revise({ environmentId, input: { ...target, entry: draft } }),
            )
          }
        />
        <Button
          label="Reject"
          size="compact"
          tone="secondary"
          disabled={busy || !canRetire}
          onPress={() =>
            void run("Could not reject the draft", () => retire({ environmentId, input: target }))
          }
        />
      </View>
    </View>
  );
}
