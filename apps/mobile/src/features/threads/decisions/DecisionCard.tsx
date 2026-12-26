import { useAtomValue } from "@effect/atom-react";
import {
  DECISION_EXPIRY_CHOICES,
  DECISION_EXPIRY_LABEL,
  DECISION_STATE_LABEL,
  currentDecision,
  decisionExpiryFromChoice,
  decisionExpiryLabel,
  decisionNarrowWarning,
  decisionScopeKey,
  decisionScopeOptionLabel,
  decisionWidenWarning,
  type DecisionExpiryChoice,
  isOverride,
} from "@weave/client-runtime/decisions";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  decisionScopeLabel,
  type Decision,
  type DecisionExpiry,
  type DecisionScopeOption,
  type ScopedThreadRef,
  withoutInvisibleCharacters,
} from "@weave/contracts";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Menu } from "../../../components/ui/Menu";
import {
  decisionsConfirm,
  decisionsCorrect,
  decisionsDiscard,
  decisionsList,
  decisionsWithdraw,
} from "../../../state/decisions";
import { useEnvironmentQuery } from "../../../state/query";
import { useEnvironmentScope } from "../../../state/session";
import { useWaitingCardsEnabled } from "../../../state/thread-questions";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useChatFormField } from "../chatFormField";

const COMMAND_OPTIONS = { reportFailure: false } as const;

/** Alerts a command's failure; true when the command succeeded. */
function settled(title: string, result: AtomCommandResult<unknown, unknown>): boolean {
  if (result._tag === "Success") return true;
  if (!isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    Dialog.alert(title, error instanceof Error ? error.message : "Try again.");
  }
  return false;
}

/**
 * The card of the decision one `decision_record` call wrote, where the agent recorded it. While
 * waiting cards are off it shows the call's own tool row and reads nothing, as web does.
 */
export function DecisionCard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly decisionId: string;
  readonly renderToolRow: () => ReactNode;
}) {
  const { threadRef, decisionId } = props;
  const { environmentId, threadId } = threadRef;
  const cardsOn = useWaitingCardsEnabled(environmentId) === true;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    cardsOn && canRead ? decisionsList({ environmentId, input: { threadId } }) : null,
  );
  if (!cardsOn) return props.renderToolRow();
  // Without the read scope the list never arrives, so show nothing rather than a lasting Loading.
  if (!canRead) return null;
  const recorded = query.data?.decisions.find((entry) => entry.id === decisionId);
  if (recorded === undefined || query.data === null) {
    return (
      <Text accessibilityRole="text" className="mb-3 px-1 font-sans text-xs text-foreground-muted">
        {query.data !== null
          ? `${decisionId} is no longer available.`
          : (query.error ?? `Loading ${decisionId}…`)}
      </Text>
    );
  }
  // An edit's replacement has no card of its own, so this card follows replacements to the
  // decision that now stands for the one it recorded.
  const decision = currentDecision(recorded, query.data.decisions);
  return decision.state === "awaiting" ? (
    <AwaitingDecisionCard
      key={decision.updatedAt}
      decision={decision}
      scopes={query.data.scopes}
      replaces={query.data.replaced.find(({ id }) => id === decision.replaces)}
      threadRef={threadRef}
      onChanged={query.refresh}
    />
  ) : (
    <SettledDecisionRow
      key={decision.id}
      decision={decision}
      recordedAs={decision.id === recorded.id ? undefined : recorded.id}
      threadRef={threadRef}
      onChanged={query.refresh}
    />
  );
}

function DecisionSource(props: { readonly decision: Decision }) {
  const { questionId } = props.decision.source;
  return <>{questionId === undefined ? "Your answer" : `Your answer to ${questionId}`}</>;
}

export function Field(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <View className="flex-row items-center gap-2">
      <Text className="w-20 font-sans text-xs text-foreground-muted">{props.label}</Text>
      <View className="min-w-0 flex-1">{props.children}</View>
    </View>
  );
}

function FieldValue(props: { readonly children: ReactNode }) {
  return <Text className="font-sans text-xs text-foreground">{props.children}</Text>;
}

/** A field whose value opens a menu of its choices. */
export function FieldMenu(props: {
  readonly label: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly choices: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly selected: string;
  readonly onChoose: (id: string) => void;
}) {
  const trigger = (
    <View className="min-h-9 flex-row items-center">
      <Text
        className={
          props.disabled
            ? "font-sans text-xs text-foreground-muted"
            : "font-weave-medium text-xs text-foreground underline"
        }
      >
        {props.value}
      </Text>
    </View>
  );
  if (props.disabled) return trigger;
  return (
    <Menu
      title={props.label}
      accessibilityRole="button"
      accessibilityLabel={`${props.label}: ${props.value}`}
      actions={props.choices.map((choice) => ({
        id: choice.id,
        title: choice.title,
        state: choice.id === props.selected ? ("on" as const) : ("off" as const),
      }))}
      onPressAction={({ nativeEvent: { event } }) => props.onChoose(event)}
    >
      {trigger}
    </Menu>
  );
}

function ConditionQuote(props: { readonly condition: string }) {
  return (
    <View className="border-l-2 border-border pl-2">
      <Text selectable className="font-sans text-xs text-foreground-muted">
        Your condition: <Text className="text-foreground">“{props.condition}”</Text>
      </Text>
    </View>
  );
}

/** A decision awaiting the user, with Confirm, Edit and Discard and its scope and expiry. */
export function AwaitingDecisionCard(props: {
  readonly decision: Decision;
  readonly scopes: ReadonlyArray<DecisionScopeOption>;
  /** The decision this one replaces once confirmed. */
  readonly replaces: Decision | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly onChanged: () => void;
}) {
  const { decision, replaces } = props;
  const { environmentId } = props.threadRef;
  const canConfirm = useAtomValue(decisionsConfirm.permissionAtom(environmentId));
  const canCorrect = useAtomValue(decisionsCorrect.permissionAtom(environmentId));
  const canDiscard = useAtomValue(decisionsDiscard.permissionAtom(environmentId));
  const confirm = useAtomCommand(decisionsConfirm, COMMAND_OPTIONS);
  const correct = useAtomCommand(decisionsCorrect, COMMAND_OPTIONS);
  const discard = useAtomCommand(decisionsDiscard, COMMAND_OPTIONS);
  const options = props.scopes.some(
    ({ scope }) => decisionScopeKey(scope) === decisionScopeKey(decision.scope),
  )
    ? props.scopes
    : [{ scope: decision.scope, threadCount: 0 }, ...props.scopes];
  const [scopeKey, setScopeKey] = useState(decisionScopeKey(decision.scope));
  const [expiry, setExpiry] = useState<DecisionExpiry>(decision.expiry);
  const [expiryChoice, setExpiryChoice] = useState<DecisionExpiryChoice>(
    decision.expiry.kind === "replaced" ? "replaced" : "date",
  );
  const [correction, setCorrection] = useState<string | null>(null);
  const form = useChatFormField(correction !== null);
  const [conditionDraft, setConditionDraft] = useState(decision.condition ?? "");
  const [busy, setBusy] = useState(false);
  // The server refuses invisible characters, so strip them the way web does before sending.
  const wording = withoutInvisibleCharacters(correction ?? "").trim();
  const condition = withoutInvisibleCharacters(conditionDraft).trim();
  const optionFor = (key: string) => options.find(({ scope }) => decisionScopeKey(scope) === key);
  const chosen = optionFor(scopeKey) ?? options[0]!;
  const narrowing = decisionNarrowWarning(chosen.scope, replaces);
  const choice = { scope: chosen.scope, expiry };

  async function run(title: string, action: () => Promise<AtomCommandResult<unknown, unknown>>) {
    if (busy) return;
    setBusy(true);
    const ok = settled(title, await action());
    setBusy(false);
    if (ok) props.onChanged();
  }

  const chooseScope = (key: string) => {
    const next = optionFor(key);
    if (next === undefined) return;
    const warning = decisionWidenWarning(chosen, next);
    if (warning === null) {
      setScopeKey(key);
      return;
    }
    Dialog.confirm({
      title: `Widen ${decision.id}?`,
      message: warning,
      confirmText: `Widen to ${decisionScopeLabel(next.scope)}`,
      cancelText: `Keep ${decisionScopeLabel(chosen.scope)}`,
      onConfirm: () => setScopeKey(key),
    });
  };

  const expiryChoices = [
    ...(decision.expiry.kind === "date"
      ? [{ id: "date", title: decisionExpiryLabel(decision.expiry) }]
      : []),
    ...DECISION_EXPIRY_CHOICES.map((id) => ({ id, title: DECISION_EXPIRY_LABEL[id] })),
  ];
  const chooseExpiry = (id: string) => {
    if (id === "date") {
      setExpiryChoice("date");
      setExpiry(decision.expiry);
      return;
    }
    const preset = DECISION_EXPIRY_CHOICES.find((value) => value === id);
    if (preset === undefined) return;
    setExpiryChoice(preset);
    setExpiry(decisionExpiryFromChoice(preset, Date.now()));
  };

  return (
    <View
      accessibilityLabel={`${decision.id}: decision awaiting your confirmation`}
      className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4"
    >
      <View className="flex-row items-start gap-2">
        <Text className="min-w-0 flex-1 font-weave-bold text-base text-foreground">
          <Text className="text-foreground-muted">{decision.id} </Text>
          Decision
        </Text>
        <View className="rounded-full bg-adaptive-sky-500-a12-a16 px-2 py-0.5">
          <Text className="font-weave-bold text-2xs text-adaptive-sky-700-300">
            {DECISION_STATE_LABEL.awaiting}
          </Text>
        </View>
      </View>
      {correction === null ? (
        <>
          <Text selectable className="font-sans text-sm leading-5 text-foreground">
            {decision.text}
          </Text>
          {decision.condition === undefined ? null : (
            <ConditionQuote condition={decision.condition} />
          )}
        </>
      ) : (
        <View className="gap-1.5">
          <Text className="font-sans text-xs text-foreground-muted">Decision</Text>
          <TextInput
            accessibilityLabel={`Your wording for ${decision.id}`}
            placeholder="Write the decision as you want it recorded"
            value={correction}
            maxLength={1_000}
            multiline
            editable={!busy}
            className="min-h-12 rounded-2xl border border-border bg-input px-3.5 py-3 font-sans text-sm text-foreground"
            onChangeText={setCorrection}
            {...form.field}
          />
          <Text className="pt-1 font-sans text-xs text-foreground-muted">Condition</Text>
          <TextInput
            accessibilityLabel={`Your condition for ${decision.id}`}
            placeholder="Condition, if any"
            value={conditionDraft}
            maxLength={1_000}
            multiline
            editable={!busy}
            className="min-h-12 rounded-2xl border border-border bg-input px-3.5 py-3 font-sans text-sm text-foreground"
            onChangeText={setConditionDraft}
            {...form.field}
          />
        </View>
      )}
      <View className="gap-1">
        <Field label="Applies to">
          <FieldMenu
            label="Applies to"
            value={decisionScopeOptionLabel(chosen)}
            disabled={!canConfirm || busy}
            choices={options.map((option) => ({
              id: decisionScopeKey(option.scope),
              title: decisionScopeOptionLabel(option),
            }))}
            selected={scopeKey}
            onChoose={chooseScope}
          />
        </Field>
        <Field label="Until">
          <FieldMenu
            label="Until"
            value={
              expiryChoices.find(({ id }) => id === expiryChoice)?.title ??
              decisionExpiryLabel(expiry)
            }
            disabled={!canConfirm || busy}
            choices={expiryChoices}
            selected={expiryChoice}
            onChoose={chooseExpiry}
          />
        </Field>
        {decision.replaces === undefined ? null : (
          <Field label="Replaces">
            <FieldValue>
              {replaces === undefined
                ? decision.replaces
                : `${replaces.id} (${decisionScopeLabel(replaces.scope)}): ${replaces.text}`}
            </FieldValue>
          </Field>
        )}
        <Field label="From">
          <FieldValue>
            <DecisionSource decision={decision} />
          </FieldValue>
        </Field>
      </View>
      {narrowing === null ? null : (
        <View
          accessibilityRole="alert"
          className="rounded-xl border border-warning-border bg-warning p-3"
        >
          <Text className="font-sans text-xs leading-snug text-warning-foreground">
            {narrowing}
          </Text>
        </View>
      )}
      {correction === null ? (
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            label="Confirm"
            tone="primary"
            accessibilityLabel={`Confirm ${decision.id}`}
            accessibilityHint="The decision takes effect, with the scope and expiry shown here."
            disabled={!canConfirm || busy}
            onPress={() =>
              void run("Could not confirm decision", () =>
                confirm({ environmentId, input: { id: decision.id, ...choice } }),
              )
            }
          />
          <Button
            label="Edit"
            accessibilityLabel={`Edit ${decision.id}`}
            accessibilityHint="Rewrite it in your own words; your wording takes effect when you save."
            disabled={!canCorrect || busy}
            onPress={() => {
              setCorrection(decision.text);
              setConditionDraft(decision.condition ?? "");
            }}
          />
          <View className="flex-1" />
          <Button
            label="Discard"
            tone="text"
            accessibilityLabel={`Discard ${decision.id}`}
            accessibilityHint="Drop it without recording anything."
            disabled={!canDiscard || busy}
            onPress={() =>
              void run("Could not discard decision", () =>
                discard({ environmentId, input: { id: decision.id } }),
              )
            }
          />
        </View>
      ) : (
        <View className="flex-row flex-wrap items-center gap-2" {...form.actions}>
          <Button
            label="Save and confirm"
            tone="primary"
            disabled={!canCorrect || busy || wording === ""}
            onPress={() =>
              void run("Could not edit decision", () =>
                correct({
                  environmentId,
                  input: {
                    id: decision.id,
                    text: wording,
                    ...(condition === "" ? {} : { condition }),
                    ...choice,
                  },
                }),
              )
            }
          />
          <Button label="Cancel" disabled={busy} onPress={() => setCorrection(null)} />
        </View>
      )}
      {!canConfirm && !canCorrect && !canDiscard ? (
        <Text className="font-sans text-xs text-foreground-tertiary">
          This connection cannot confirm decisions.
        </Text>
      ) : null}
    </View>
  );
}

/** A settled decision in one quiet row; it expands to its full wording and condition. */
export function SettledDecisionRow(props: {
  readonly decision: Decision;
  /** The decision this card recorded, when `decision` has since replaced it. */
  readonly recordedAs: string | undefined;
  /**
   * The title of the thread the decision came from, when another thread recorded it. Such a row
   * is read-only here; its own thread edits or withdraws it.
   */
  readonly inheritedFrom?: string;
  readonly threadRef: ScopedThreadRef;
  readonly onChanged: () => void;
}) {
  const { decision } = props;
  const inherited = props.inheritedFrom !== undefined;
  const override = isOverride(decision);
  const { environmentId } = props.threadRef;
  const canWithdraw = useAtomValue(decisionsWithdraw.permissionAtom(environmentId));
  const canCorrect = useAtomValue(decisionsCorrect.permissionAtom(environmentId));
  const withdraw = useAtomCommand(decisionsWithdraw, COMMAND_OPTIONS);
  const correct = useAtomCommand(decisionsCorrect, COMMAND_OPTIONS);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  // The wording being edited and the decision as the user opened it, which the server checks.
  const [editing, setEditing] = useState<{
    readonly text: string;
    readonly condition: string;
    readonly seen: {
      readonly threadId: Decision["source"]["threadId"];
      readonly updatedAt: string;
    };
  } | null>(null);
  const form = useChatFormField(editing !== null);
  const wording = withoutInvisibleCharacters(editing?.text ?? "").trim();
  const condition = withoutInvisibleCharacters(editing?.condition ?? "").trim();
  const unchanged =
    wording === withoutInvisibleCharacters(decision.text).trim() &&
    condition === withoutInvisibleCharacters(decision.condition ?? "").trim();
  const saveEdit = () => {
    if (busy || editing === null || wording === "" || unchanged) return;
    setBusy(true);
    void correct({
      environmentId,
      input: {
        id: decision.id,
        text: wording,
        ...(condition === "" ? {} : { condition }),
        confirmed: editing.seen,
      },
    }).then((result) => {
      setBusy(false);
      // A refusal leaves the draft open; the refreshed list shows what changed.
      if (settled("Could not edit decision", result)) setEditing(null);
      props.onChanged();
    });
  };
  const outcome = [
    decision.state === "confirmed"
      ? `${decisionScopeLabel(decision.scope)} · ${decisionExpiryLabel(decision.expiry)}`
      : decision.state === "replaced" && decision.replacedBy !== undefined
        ? `Replaced by ${decision.replacedBy}`
        : DECISION_STATE_LABEL[decision.state],
    ...(props.recordedAs === undefined ? [] : [`Current version of ${props.recordedAs}`]),
    ...(inherited ? [`From ${props.inheritedFrom}`] : []),
  ].join(" · ");
  return (
    <View className="mb-3 gap-2 rounded-2xl border border-border bg-card-alt px-3.5 py-2.5">
      <View className="flex-row items-center gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${decision.id}: ${DECISION_STATE_LABEL[decision.state]} decision. ${decision.text}.${decision.condition === undefined ? "" : ` Your condition: ${decision.condition}.`} ${outcome}`}
          accessibilityHint={expanded ? "Shows one line" : "Shows the whole decision"}
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((current) => !current)}
          className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 active:opacity-70"
        >
          <Text
            numberOfLines={expanded ? undefined : 1}
            className="font-weave-medium text-sm text-foreground-secondary"
          >
            <Text className="font-weave-bold text-foreground-muted">{decision.id} </Text>
            {decision.text}
          </Text>
          {decision.condition === undefined ? null : (
            <Text
              numberOfLines={expanded ? undefined : 1}
              className="font-sans text-xs text-foreground-muted"
            >
              {`Your condition: “${decision.condition}”`}
            </Text>
          )}
          <Text numberOfLines={1} className="font-sans text-xs text-foreground-muted">
            {outcome}
          </Text>
        </Pressable>
        {decision.state === "confirmed" && !inherited && canCorrect && editing === null ? (
          <Button
            label="Edit"
            size="compact"
            accessibilityLabel={`Edit ${decision.id}`}
            accessibilityHint="Reword it; your wording replaces it at the same scope and end date."
            disabled={busy}
            onPress={() =>
              setEditing({
                text: withoutInvisibleCharacters(decision.text),
                condition: withoutInvisibleCharacters(decision.condition ?? ""),
                seen: { threadId: decision.source.threadId, updatedAt: decision.updatedAt },
              })
            }
          />
        ) : null}
        {decision.state === "confirmed" && !inherited && canWithdraw ? (
          <Button
            label={override ? "End now" : "Withdraw"}
            size="compact"
            accessibilityLabel={`${override ? "End now" : "Withdraw"} ${decision.id}`}
            accessibilityHint={
              override
                ? "Ends it before its end date; threads it reaches drop it from their next turn."
                : "Stop applying it; threads it reaches drop it from their next turn."
            }
            disabled={busy}
            onPress={() => {
              if (busy) return;
              setBusy(true);
              void withdraw({ environmentId, input: { id: decision.id } }).then((result) => {
                setBusy(false);
                const failure = override ? "Could not end decision" : "Could not withdraw decision";
                if (settled(failure, result)) props.onChanged();
              });
            }}
          />
        ) : null}
      </View>
      {editing === null ? null : (
        <View className="gap-1.5">
          <Text className="font-sans text-xs text-foreground-muted">Decision</Text>
          <TextInput
            accessibilityLabel={`Your wording for ${decision.id}`}
            placeholder="What agents should do, in your words"
            value={editing.text}
            maxLength={1_000}
            multiline
            editable={!busy}
            className="min-h-12 rounded-2xl border border-border bg-input px-3.5 py-3 font-sans text-sm text-foreground"
            onChangeText={(text) => setEditing({ ...editing, text })}
            {...form.field}
          />
          <Text className="pt-1 font-sans text-xs text-foreground-muted">Condition</Text>
          <TextInput
            accessibilityLabel={`Your condition for ${decision.id}`}
            placeholder="Condition, if any"
            value={editing.condition}
            maxLength={1_000}
            multiline
            editable={!busy}
            className="min-h-12 rounded-2xl border border-border bg-input px-3.5 py-3 font-sans text-sm text-foreground"
            onChangeText={(text) => setEditing({ ...editing, condition: text })}
            {...form.field}
          />
          <Text className="font-sans text-xs text-foreground-muted">
            {`Saved as a new decision that replaces ${decision.id}, with the same scope and end date.`}
          </Text>
          <View className="flex-row flex-wrap items-center gap-2" {...form.actions}>
            <Button
              label="Save edit"
              tone="primary"
              disabled={busy || wording === "" || unchanged}
              onPress={saveEdit}
            />
            <Button label="Cancel" disabled={busy} onPress={() => setEditing(null)} />
          </View>
        </View>
      )}
      {expanded ? (
        <View className="gap-1.5">
          <Text className="font-sans text-xs text-foreground-muted">
            From <DecisionSource decision={decision} />
            {decision.replaces === undefined ? "" : ` · Replaces ${decision.replaces}`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
