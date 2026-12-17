import { useAtomValue } from "@effect/atom-react";
import {
  DECISION_EXPIRY_LABEL,
  decisionExpiryFromChoice,
  decisionScopeKey,
  decisionScopeOptionLabel,
  decisionWidenWarning,
} from "@weave/client-runtime/decisions";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  SEND_IMMEDIATELY_HELP,
  SEND_IMMEDIATELY_LABEL,
  USER_OVERRIDE_LIMITS,
  type UserOverrideAddReport,
  userOverrideAddFailure,
  userOverrideAddReport,
  userOverrideAddRequest,
} from "@weave/client-runtime/user-override";
import {
  decisionScopeLabel,
  type DecisionScopeOption,
  type ScopedThreadRef,
  ThreadRecordError,
  withoutInvisibleCharacters,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { uuidv4 } from "../../../lib/uuid";
import { useThreadShell } from "../../../state/entities";
import { threadRecordAdd } from "../../../state/thread-record";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Field, FieldMenu } from "../decisions/DecisionCard";

const ENDS = ["week", "month", "quarter"] as const;
type End = (typeof ENDS)[number];

const isThreadRecordError = Schema.is(ThreadRecordError);
const THREAD_SCOPE: DecisionScopeOption = { scope: { kind: "thread" }, threadCount: 1 };

const inputClassName =
  "min-h-11 rounded-2xl border border-border bg-input px-3.5 py-2.5 font-sans text-sm text-foreground";

/**
 * The user's own override: a temporary exception with a scope and an end, written to the thread
 * record and in force once added. A scope beyond this thread asks first, and it can also go at once
 * into the running turns it reaches. Every attempt reuses one entry id, so a retry after a lost
 * reply never adds a second override.
 */
export function AddOverrideCard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly scopes: ReadonlyArray<DecisionScopeOption>;
  readonly onAdded: () => void;
  /** The server refused a reach as out of date, so the scopes' counts need reading again. */
  readonly onReachChanged: () => void;
  readonly onClose: () => void;
}) {
  const { environmentId, threadId } = props.threadRef;
  const canAdd = useAtomValue(threadRecordAdd.permissionAtom(environmentId));
  const add = useAtomCommand(threadRecordAdd, { reportFailure: false });
  const [entryId] = useState(uuidv4);
  const [text, setText] = useState("");
  const [label, setLabel] = useState("");
  const [covers, setCovers] = useState("");
  const [end, setEnd] = useState<End>("week");
  // The until a preset sets, fixed when chosen so a retry sends the same override.
  const [until, setUntil] = useState(() => untilFor("week"));
  const [scopeKey, setScopeKey] = useState(decisionScopeKey(THREAD_SCOPE.scope));
  // The thread count the user accepted for the scope chosen beyond this thread.
  const [accepted, setAccepted] = useState<number | undefined>(undefined);
  const [sendNow, setSendNow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [report, setReport] = useState<UserOverrideAddReport | null>(null);
  const options = props.scopes.length > 0 ? props.scopes : [THREAD_SCOPE];
  const thread = options.find(({ scope }) => scope.kind === "thread") ?? THREAD_SCOPE;
  const optionFor = (key: string) => options.find(({ scope }) => decisionScopeKey(scope) === key);
  const chosen = optionFor(scopeKey) ?? options[0]!;
  const wording = withoutInvisibleCharacters(text).trim();
  const coversLine = withoutInvisibleCharacters(covers).trim();
  const title = withoutInvisibleCharacters(label).trim();
  const ready = canAdd && !busy && wording !== "" && coversLine !== "";

  const confirmReach = (next: DecisionScopeOption, then: () => void) => {
    const warning = decisionWidenWarning(thread, next);
    if (warning === null) return then();
    Dialog.confirm({
      title: "Widen this override?",
      message: warning,
      confirmText: `Widen to ${decisionScopeLabel(next.scope)}`,
      cancelText: next === chosen ? "Cancel" : `Keep ${decisionScopeLabel(chosen.scope)}`,
      onConfirm: () => {
        setScopeKey(decisionScopeKey(next.scope));
        setAccepted(next.threadCount);
        then();
      },
    });
  };

  const chooseScope = (key: string) => {
    const next = optionFor(key);
    if (next === undefined) return;
    if (next.scope.kind === "thread") {
      setScopeKey(key);
      setAccepted(undefined);
      return;
    }
    confirmReach(next, () => {});
  };

  async function send(wideningCount: number | undefined) {
    setBusy(true);
    setRefusal(null);
    const input = userOverrideAddRequest(threadId, entryId, {
      label: title,
      text: wording,
      appliesTo: coversLine,
      until,
      scope: chosen.scope,
      wideningCount,
      sendImmediately: sendNow,
    });
    const result = await add({ environmentId, input });
    setBusy(false);
    if (result._tag === "Success") {
      props.onAdded();
      const outcome = userOverrideAddReport(input, result.value);
      if (outcome === null) return props.onClose();
      return setReport(outcome);
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    if (isThreadRecordError(error) && error.code === "widen") {
      setScopeKey(decisionScopeKey(THREAD_SCOPE.scope));
      setAccepted(undefined);
      props.onReachChanged();
    }
    setRefusal(
      userOverrideAddFailure(error).message ??
        (error instanceof Error ? error.message : "Try again."),
    );
  }

  const submit = () => {
    if (!ready) return;
    // A reach that changed since the user accepted it is asked again before sending.
    if (chosen.scope.kind !== "thread" && accepted !== chosen.threadCount)
      return confirmReach(chosen, () => void send(chosen.threadCount));
    void send(accepted);
  };

  if (report !== null)
    return <AddedReport threadRef={props.threadRef} report={report} onClose={props.onClose} />;

  return (
    <View
      accessibilityLabel="Add override"
      className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4"
    >
      <View className="gap-1.5">
        <Text className="font-sans text-xs text-foreground-muted">Override</Text>
        <TextInput
          accessibilityLabel="Override"
          placeholder="What agents should do differently, and why"
          value={text}
          maxLength={USER_OVERRIDE_LIMITS.text}
          multiline
          editable={canAdd && !busy}
          className={`min-h-16 ${inputClassName}`}
          onChangeText={setText}
        />
        <Text className="pt-1 font-sans text-xs text-foreground-muted">Covers</Text>
        <TextInput
          accessibilityLabel="Covers"
          placeholder="What it is about, such as test runs"
          value={covers}
          maxLength={USER_OVERRIDE_LIMITS.appliesTo}
          editable={canAdd && !busy}
          className={inputClassName}
          onChangeText={setCovers}
        />
        <Text className="pt-1 font-sans text-xs text-foreground-muted">Title</Text>
        <TextInput
          accessibilityLabel="Title"
          placeholder="Optional; its first line when blank"
          value={label}
          maxLength={USER_OVERRIDE_LIMITS.label}
          editable={canAdd && !busy}
          className={inputClassName}
          onChangeText={setLabel}
        />
      </View>
      <View className="gap-1">
        <Field label="Applies to">
          <FieldMenu
            label="Applies to"
            value={decisionScopeOptionLabel(chosen)}
            disabled={!canAdd || busy}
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
            value={DECISION_EXPIRY_LABEL[end]}
            disabled={!canAdd || busy}
            choices={ENDS.map((id) => ({ id, title: DECISION_EXPIRY_LABEL[id] }))}
            selected={end}
            onChoose={(id) => {
              const preset = ENDS.find((value) => value === id);
              if (preset === undefined) return;
              setEnd(preset);
              setUntil(untilFor(preset));
            }}
          />
        </Field>
      </View>
      <View className="flex-row items-start gap-3">
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="font-weave-medium text-sm text-foreground">
            {SEND_IMMEDIATELY_LABEL}
          </Text>
          <Text className="font-sans text-xs leading-snug text-foreground-muted">
            {SEND_IMMEDIATELY_HELP}
          </Text>
        </View>
        <ThemedSwitch
          accessibilityLabel={SEND_IMMEDIATELY_LABEL}
          accessibilityHint={SEND_IMMEDIATELY_HELP}
          value={sendNow}
          disabled={!canAdd || busy}
          onValueChange={setSendNow}
        />
      </View>
      {refusal === null ? null : (
        <Text accessibilityRole="alert" selectable className="text-sm text-danger-foreground">
          {refusal}
        </Text>
      )}
      <View className="flex-row flex-wrap items-center gap-2">
        <Button
          label="Add override"
          tone="primary"
          accessibilityHint="It applies from each thread's next turn, and at once to running agents when chosen above."
          disabled={!ready}
          onPress={submit}
        />
        <Button label="Cancel" tone="text" disabled={busy} onPress={props.onClose} />
      </View>
    </View>
  );
}

function untilFor(end: End): string {
  const expiry = decisionExpiryFromChoice(end, Date.now());
  return expiry.kind === "date" ? expiry.at : "";
}

/** What adding the override did beyond saving it, kept until the user closes it. */
function AddedReport(props: {
  readonly threadRef: ScopedThreadRef;
  readonly report: UserOverrideAddReport;
  readonly onClose: () => void;
}) {
  const { report } = props;
  return (
    <View
      accessibilityLabel="Override added"
      accessibilityLiveRegion="polite"
      className="mb-3 gap-2 rounded-[20px] border border-border bg-card-alt p-4"
    >
      <Text className="font-weave-bold text-base text-foreground">Override added</Text>
      {report.notes.map((note) =>
        report.attention ? (
          <View key={note} className="rounded-xl border border-warning-border bg-warning p-3">
            <Text className="font-sans text-xs leading-snug text-warning-foreground">{note}</Text>
          </View>
        ) : (
          <Text key={note} className="font-sans text-sm text-foreground-secondary">
            {note}
          </Text>
        ),
      )}
      {report.threads.map(({ threadId, outcome, detail }) => (
        <View key={threadId} className="gap-0.5">
          <OutcomeThreadName threadRef={{ ...props.threadRef, threadId }} />
          <Text
            className={
              outcome === "steered"
                ? "font-sans text-xs text-foreground-muted"
                : "font-sans text-xs text-warning-foreground"
            }
          >
            {detail}
          </Text>
        </View>
      ))}
      <View className="items-start">
        <Button label="Done" size="compact" onPress={props.onClose} />
      </View>
    </View>
  );
}

function OutcomeThreadName(props: { readonly threadRef: ScopedThreadRef }) {
  const title = useThreadShell(props.threadRef)?.title;
  return (
    <Text className="font-weave-medium text-sm text-foreground">
      {title === undefined ? "A thread you can’t see here" : withoutInvisibleCharacters(title)}
    </Text>
  );
}
