import { useAtomValue } from "@effect/atom-react";
import { DECISION_STATE_LABEL, isOverride } from "@weave/client-runtime/decisions";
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
  type ThreadRecordPage,
} from "@weave/contracts";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { decisionsList, decisionsOverview } from "../../../state/decisions";
import { useThreadShell } from "../../../state/entities";
import { useEnvironmentQuery, type EnvironmentQueryView } from "../../../state/query";
import { useEnvironmentScope } from "../../../state/session";
import {
  threadRecordAdd,
  threadRecordRead,
  threadRecordRetire,
  threadRecordRevise,
} from "../../../state/thread-record";
import { useAtomCommand } from "../../../state/use-atom-command";
import { AwaitingDecisionCard, SettledDecisionRow } from "../decisions/DecisionCard";
import { AddOverrideCard } from "./AddOverrideCard";
import { OverrideActivityHistory } from "./OverrideReceipts";

const COMMAND_OPTIONS = { reportFailure: false } as const;

const untilDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const RECORD_KIND_LABEL: Record<ThreadRecordEntry["kind"], string> = {
  instruction: "Standing instruction",
  decision: "Decision",
};

/**
 * What applies to the thread: its overrides, rare temporary exceptions with an end date, then any
 * permanent guidance kept so it can be withdrawn once moved to its source. Proposals wait below
 * without counting as waiting on the user; History shows on request; other threads' rows are read-only.
 */
export function ThreadInstructions(props: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = props.threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const [showHistory, setShowHistory] = useState(false);
  const [adding, setAdding] = useState(false);
  const canAdd = useAtomValue(threadRecordAdd.permissionAtom(environmentId));
  const overview = useEnvironmentQuery(
    canRead ? decisionsOverview({ environmentId, input: { threadId } }) : null,
  );
  const decisions = useEnvironmentQuery(
    canRead ? decisionsList({ environmentId, input: { threadId } }) : null,
  );
  // Older servers list this thread's records separately from the decisions overview.
  const legacy = canRead && overview.data !== null && overview.data.record === undefined;
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const current = useEnvironmentQuery(
    legacy
      ? threadRecordRead({
          environmentId,
          input: { threadId, view: "current", after: cursors.at(-1) ?? 0 },
        })
      : null,
  );
  const next = current.data?.next ?? null;
  const retired = useEnvironmentQuery(
    canRead && showHistory
      ? threadRecordRead({ environmentId, input: { threadId, view: "retired" } })
      : null,
  );
  const expired = useEnvironmentQuery(
    canRead && showHistory
      ? threadRecordRead({ environmentId, input: { threadId, view: "expired" } })
      : null,
  );
  // A withdrawn or rejected entry leaves what applies and joins the retired history.
  const refreshRecord = () => {
    overview.refresh();
    if (legacy) current.refresh();
    retired.refresh();
  };
  // A settled decision leaves the thread's list for what applies or its history.
  const refreshDecisions = () => {
    overview.refresh();
    decisions.refresh();
  };
  const shell = useThreadShell(props.threadRef);
  const recordDrafts = shell?.recordDraftCount ?? 0;
  const pendingDecisions = shell?.pendingDecisionCount ?? 0;
  // The summary streams; when its counts move, reread now so a new or resolved item shows at once.
  const counted = useRef({ drafts: recordDrafts, decisions: pendingDecisions });
  const rereadChanged = useEffectEvent((drafts: number, pending: number) => {
    const previous = counted.current;
    counted.current = { drafts, decisions: pending };
    if (previous.drafts !== drafts) refreshRecord();
    if (previous.decisions !== pending) refreshDecisions();
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- rereads what applies when the streamed summary counts change, so a proposal shows before the next poll
  useEffect(() => {
    rereadChanged(recordDrafts, pendingDecisions);
  }, [recordDrafts, pendingDecisions]);
  // History has no poll of its own; the overview's poll shows when an entry stops applying, retired
  // or expired, including from another client, and open History rereads then.
  const activeIds = (overview.data?.record?.inForce ?? []).map(({ id }) => id).join(" ");
  const shownActive = useRef(activeIds);
  const rereadHistory = useEffectEvent((ids: string) => {
    const previous = shownActive.current;
    shownActive.current = ids;
    const kept = new Set(ids.split(" "));
    const left = previous !== "" && previous.split(" ").some((id) => !kept.has(id));
    if (!left || !showHistory) return;
    retired.refresh();
    expired.refresh();
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- rereads open History when the polled overview drops an entry in force, since History itself does not poll
  useEffect(() => {
    rereadHistory(activeIds);
  }, [activeIds]);

  if (!canRead) {
    return (
      <Text className="px-1 font-sans text-sm text-foreground-secondary">
        This connection cannot read this thread's overrides.
      </Text>
    );
  }

  const sources = overview.data?.sources ?? [];
  const inheritedFrom = (source: ScopedThreadRef["threadId"]) =>
    source === threadId
      ? undefined
      : (sources.find((thread) => thread.threadId === source)?.title ?? "another thread");
  const inForce = overview.data?.inForce ?? [];
  const entries =
    overview.data?.record?.inForce ??
    current.data?.entries.filter((entry) => entry.state === "active") ??
    [];
  const drafts =
    overview.data?.record?.proposed ??
    current.data?.entries.filter((entry) => entry.state === "proposed") ??
    [];
  const all = decisions.data?.decisions ?? [];
  const awaiting = all.filter(({ state }) => state === "awaiting");
  const past = all.filter(({ state }) => state !== "confirmed" && state !== "awaiting");
  const error = overview.error ?? decisions.error ?? current.error;
  const loading =
    (current.isPending && current.data === null) ||
    (overview.isPending && overview.data === null) ||
    (decisions.isPending && decisions.data === null);
  const overrides = {
    decisions: inForce.filter(isOverride),
    entries: entries.filter(isOverride),
  };
  const permanent = {
    decisions: inForce.filter((decision) => !isOverride(decision)),
    entries: entries.filter((entry) => !isOverride(entry)),
  };
  const decisionRow = (decision: Decision) => (
    <SettledDecisionRow
      key={decision.id}
      decision={decision}
      recordedAs={undefined}
      inheritedFrom={inheritedFrom(decision.source.threadId)}
      threadRef={props.threadRef}
      onChanged={refreshDecisions}
    />
  );
  const entryRow = (entry: ThreadRecordEntry) => (
    <RecordEntryRow
      key={`${entry.threadId}:${entry.id}:${entry.revision}`}
      entry={entry}
      inheritedFrom={inheritedFrom(entry.threadId)}
      threadRef={props.threadRef}
      onChanged={refreshRecord}
    />
  );

  return (
    <View className="gap-4">
      {error === null ? null : (
        <View className="items-start gap-2 px-1">
          <Text selectable className="text-sm text-danger-foreground">
            Could not load overrides. {error}
          </Text>
          <Button
            label="Try again"
            size="compact"
            onPress={() => {
              refreshDecisions();
              if (legacy) current.refresh();
            }}
          />
        </View>
      )}
      {legacy ? (
        <Text className="px-1 font-sans text-sm text-foreground-secondary">
          This server only lists standing instructions from this thread.
        </Text>
      ) : null}
      <Section title="Overrides">
        {overview.data === null ? null : (
          <View className="items-start pb-1">
            <Button
              label="Add override"
              size="compact"
              accessibilityHint={
                canAdd
                  ? "Make a temporary exception with a scope and an end date."
                  : "This connection can only read overrides."
              }
              disabled={!canAdd || adding}
              onPress={() => setAdding(true)}
            />
          </View>
        )}
        {adding && overview.data !== null ? (
          <AddOverrideCard
            threadRef={props.threadRef}
            scopes={overview.data.scopes}
            onAdded={refreshRecord}
            onReachChanged={overview.refresh}
            onClose={() => setAdding(false)}
          />
        ) : null}
        {overrides.decisions.map(decisionRow)}
        {overrides.entries.map(entryRow)}
        {loading ? (
          <Text className="px-1 font-sans text-sm text-foreground-secondary">Loading…</Text>
        ) : !legacy &&
          overrides.decisions.length === 0 &&
          overrides.entries.length === 0 &&
          error === null ? (
          <Text className="px-1 font-sans text-sm text-foreground-secondary">
            No overrides apply to this thread. An override is a rare, temporary exception to how
            agents normally work here, with a scope and an end date.
          </Text>
        ) : null}
      </Section>
      {permanent.decisions.length === 0 && permanent.entries.length === 0 ? null : (
        <Section title="Permanent guidance">
          <Text className="px-1 pb-1 font-sans text-xs text-foreground-muted">
            Recorded before overrides and still applied. Move what still matters to where it
            belongs, such as project instructions or a ticket, then withdraw it here.
          </Text>
          {permanent.decisions.map(decisionRow)}
          {permanent.entries.map(entryRow)}
        </Section>
      )}
      {awaiting.length === 0 && drafts.length === 0 ? null : (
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
              onChanged={refreshRecord}
            />
          ))}
        </Section>
      )}
      {legacy && (cursors.length > 0 || next !== null) ? (
        <View className="flex-row flex-wrap gap-2">
          {cursors.length > 0 ? (
            <Button
              label="Previous instructions"
              size="compact"
              onPress={() => setCursors(cursors.slice(0, -1))}
            />
          ) : null}
          {next !== null ? (
            <Button
              label="Next instructions"
              size="compact"
              onPress={() => setCursors([...cursors, next])}
            />
          ) : null}
        </View>
      ) : null}
      <View className="items-start">
        <Button
          label={showHistory ? "Hide history" : "Show history"}
          size="compact"
          tone="text"
          accessibilityHint="Lists agents' override changes, and overrides and guidance that were replaced, withdrawn, discarded or expired"
          onPress={() => setShowHistory(!showHistory)}
        />
      </View>
      {showHistory ? (
        <OverrideActivityHistory threadRef={props.threadRef} onChanged={refreshRecord} />
      ) : null}
      {showHistory ? (
        <InstructionHistory
          threadRef={props.threadRef}
          decisions={past}
          retired={retired}
          expired={expired}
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

type RecordPageQuery = Pick<EnvironmentQueryView<ThreadRecordPage>, "data" | "error" | "isPending">;

/** Read only once the user asks for history, since it reaches past what applies now. */
function InstructionHistory(props: {
  readonly threadRef: ScopedThreadRef;
  readonly decisions: ReadonlyArray<Decision>;
  readonly retired: RecordPageQuery;
  readonly expired: RecordPageQuery;
  readonly onDecisionsChanged: () => void;
}) {
  const { retired, expired } = props;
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
 * Withdraw, after a confirmation, when `onChanged` is given; past entries and entries another
 * thread recorded, named by `inheritedFrom`, are read-only.
 */
function RecordEntryRow(props: {
  readonly entry: ThreadRecordEntry;
  readonly inheritedFrom?: string | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly onChanged?: () => void;
}) {
  const { entry } = props;
  const { environmentId, threadId } = props.threadRef;
  const canRetire = useAtomValue(threadRecordRetire.permissionAtom(environmentId));
  const retire = useAtomCommand(threadRecordRetire, COMMAND_OPTIONS);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const status = [
    recordEntryStatus(entry),
    ...(props.inheritedFrom === undefined ? [] : [`From ${props.inheritedFrom}`]),
  ].join(" · ");
  const onChanged = props.inheritedFrom === undefined ? props.onChanged : undefined;
  const override = isOverride(entry);
  const kindLabel = override ? "Override" : RECORD_KIND_LABEL[entry.kind];
  const verb = override ? "End now" : "Withdraw";
  const withdraw = () => {
    if (busy || onChanged === undefined) return;
    Dialog.confirm({
      title: override ? `End “${entry.label}” now?` : `Withdraw “${entry.label}”?`,
      message: override
        ? "It stops before its end date; agents stop following it from their next turn."
        : "Agents stop following it from their next turn.",
      confirmText: verb,
      destructive: true,
      onConfirm: () => {
        setBusy(true);
        void retire({
          environmentId,
          input: { threadId, id: entry.id, expectedRevision: entry.revision },
        }).then((result) => {
          setBusy(false);
          const failure = override
            ? "Could not end the override"
            : "Could not withdraw the instruction";
          if (settled(failure, result)) onChanged();
        });
      },
    });
  };
  return (
    <View className="mb-3 flex-row items-center gap-2 rounded-2xl border border-border bg-card-alt px-3.5 py-2.5">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${kindLabel}: ${entry.label}. ${entry.text}. ${status}`}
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
          {`${kindLabel} · ${status}`}
        </Text>
      </Pressable>
      {entry.state === "active" && onChanged !== undefined && canRetire ? (
        <Button
          label={verb}
          size="compact"
          accessibilityLabel={`${verb} ${entry.label}`}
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
