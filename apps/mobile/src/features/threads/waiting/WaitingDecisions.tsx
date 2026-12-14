import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  type ScopedThreadRef,
  type ThreadRecordEntry,
} from "@weave/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { decisionsList } from "../../../state/decisions";
import { useEnvironmentQuery } from "../../../state/query";
import { useEnvironmentScope } from "../../../state/session";
import { threadRecordRetire, threadRecordRevise } from "../../../state/thread-record";
import { useAtomCommand } from "../../../state/use-atom-command";
import { AwaitingDecisionCard } from "../decisions/DecisionCard";
import { useRecordProposals } from "./useRecordProposals";

const COMMAND_OPTIONS = { reportFailure: false } as const;

/**
 * The thread's decisions and instruction drafts awaiting the user, reviewed together in the
 * Waiting sheet. It reads the record only when the thread's summary counts drafts in it, a page
 * at a time, with Load more while counted drafts remain past the pages read.
 */
export function WaitingDecisions(props: {
  readonly threadRef: ScopedThreadRef;
  /** Instruction and decision drafts in the thread record, from the thread's summary. */
  readonly recordDrafts: number;
  /** Decisions awaiting confirmation, from the thread's summary. */
  readonly pendingDecisions: number;
}) {
  const { environmentId, threadId } = props.threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const decisions = useEnvironmentQuery(
    canRead ? decisionsList({ environmentId, input: { threadId } }) : null,
  );
  const record = useRecordProposals(props.threadRef, canRead && props.recordDrafts > 0);
  // The summary streams; when its counts move, reread now so a new or resolved item shows at once.
  const counted = useRef({ drafts: props.recordDrafts, decisions: props.pendingDecisions });
  const rereadChanged = useEffectEvent((drafts: number, pending: number) => {
    const previous = counted.current;
    counted.current = { drafts, decisions: pending };
    if (previous.drafts !== drafts) record.refresh();
    if (previous.decisions !== pending) decisions.refresh();
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- rereads the record and decisions when the streamed summary counts change, since neither query polls for them
  useEffect(() => {
    rereadChanged(props.recordDrafts, props.pendingDecisions);
  }, [props.recordDrafts, props.pendingDecisions]);
  const awaiting = decisions.data?.decisions.filter(({ state }) => state === "awaiting") ?? [];
  const drafts = record.proposals;
  const unloaded = record.hasMore ? Math.max(0, props.recordDrafts - drafts.length) : 0;
  const error = decisions.error ?? record.error;
  const loadingDecisions =
    decisions.isPending && awaiting.length === 0 && props.pendingDecisions > 0;
  const loadingDrafts = record.isPending && drafts.length === 0 && props.recordDrafts > 0;
  if (
    !canRead ||
    (awaiting.length === 0 &&
      props.recordDrafts === 0 &&
      props.pendingDecisions === 0 &&
      error === null)
  ) {
    return null;
  }
  return (
    <View className="gap-1">
      <Text className="px-1 font-weave-bold text-xs text-foreground-muted">
        Decisions and instructions
      </Text>
      {error === null ? null : (
        <View className="items-start gap-2 px-1">
          <Text selectable className="text-sm text-danger-foreground">
            Could not load decisions and instructions. {error}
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
      {awaiting.map((decision) => (
        <AwaitingDecisionCard
          key={`${decision.id}:${decision.updatedAt}`}
          decision={decision}
          scopes={decisions.data?.scopes ?? []}
          replaces={decisions.data?.replaced.find(({ id }) => id === decision.replaces)}
          threadRef={props.threadRef}
          onChanged={decisions.refresh}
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
      {loadingDecisions || loadingDrafts ? (
        <Text className="px-2 font-sans text-sm text-foreground-secondary">Loading…</Text>
      ) : null}
      {unloaded > 0 ? (
        <View className="items-start gap-2 px-1">
          <Text className="font-sans text-xs text-foreground-muted">
            {unloaded} more {unloaded === 1 ? "draft" : "drafts"} not loaded yet.
          </Text>
          <Button
            label="Load more"
            accessibilityLabel={`Load more drafts, ${unloaded} not loaded yet`}
            size="compact"
            tone="secondary"
            loading={record.isPending}
            disabled={record.isPending}
            onPress={record.loadMore}
          />
        </View>
      ) : null}
    </View>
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

const RECORD_KIND_LABEL: Record<ThreadRecordEntry["kind"], string> = {
  instruction: "Standing instruction",
  decision: "Decision",
};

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
      accessibilityLabel={`${RECORD_KIND_LABEL[kind]} draft awaiting your review: ${label}`}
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
