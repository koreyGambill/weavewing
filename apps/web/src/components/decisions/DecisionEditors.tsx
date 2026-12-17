import { useAtomValue } from "@effect/atom-react";
import type { AtomCommandResult } from "@weave/client-runtime/state/runtime";
import {
  type Decision,
  DecisionError,
  type DecisionExpiry,
  type DecisionScope,
  decisionScopeLabel,
  decisionScopeWidens,
  type DecisionScopeOption,
  type ScopedThreadRef,
  ThreadRecordError,
  type ThreadRecordEntry,
  withoutInvisibleCharacters,
} from "@weave/contracts";
import { decisionExpiryFromChoice, decisionScopeKey } from "@weave/client-runtime/decisions";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  SEND_IMMEDIATELY_HELP,
  SEND_IMMEDIATELY_LABEL,
  USER_OVERRIDE_LIMITS,
  type UserOverrideAddReport,
  userOverrideAddFailure,
  userOverrideAddReport,
  userOverrideAddRequest,
} from "@weave/client-runtime/user-override";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { useId, useState } from "react";

import { randomUUID } from "~/lib/utils";
import { useThreadShell } from "../../state/entities";
import { formatEnvironmentQueryError } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { CardReasonForm } from "../questions/ThreadCardShell";
import { threadRecordAdd } from "../threadRecord/threadRecordState";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import {
  type DecisionScopeChoice,
  DecisionScopeSelect,
  DecisionWarning,
  DecisionWidenPrompt,
  useDecisionScopeChoice,
} from "./DecisionScopeChoice";
import { decisionsCorrect, decisionsRescope } from "./decisionState";
import { ExpiryPicker } from "./ExpiryPicker";

const threads = (count: number) => `${count} ${count === 1 ? "thread" : "threads"}`;

/**
 * The thread count a scope beyond `from` was accepted at, which the server checks again. Without
 * an accepted count the server refuses the wider scope, so the user is asked again.
 */
const widening = (from: Decision["scope"], choice: DecisionScopeChoice) =>
  decisionScopeWidens(from, choice.chosen.scope) && choice.wideningCount !== undefined
    ? { widening: { threadCount: choice.wideningCount } }
    : {};

const isDecisionError = Schema.is(DecisionError);
const isThreadRecordError = Schema.is(ThreadRecordError);

/** Whether the server refused a wider scope because its reach changed since the user accepted. */
const reachChanged = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return (isDecisionError(error) || isThreadRecordError(error)) && error.code === "widen";
};

function Refusal({ message }: { readonly message: string | null }) {
  if (message === null) return null;
  return (
    <p role="alert" className="text-xs text-destructive-foreground wrap-anywhere">
      {message}
    </p>
  );
}

/**
 * The user's own override: a temporary exception with a scope and an end, written to the thread
 * record and in force once added. It always ends, so it never becomes permanent guidance; a scope
 * beyond this thread asks first, and it can also go at once into the running turns it reaches.
 */
export function AddOverrideForm({
  threadRef,
  scopes,
  onAdded,
  onReachChanged,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly scopes: ReadonlyArray<DecisionScopeOption>;
  /** `reported` when the form stays open to show what adding it did beyond saving it. */
  readonly onAdded: (entry: ThreadRecordEntry, reported: boolean) => void;
  /** The server refused a reach as out of date, so the scopes' counts need reading again. */
  readonly onReachChanged: () => void;
  readonly onClose: () => void;
}) {
  const { environmentId, threadId } = threadRef;
  const canAdd = useAtomValue(threadRecordAdd.permissionAtom(environmentId));
  const add = useAtomCommand(threadRecordAdd);
  const scopeChoice = useDecisionScopeChoice(scopes, { kind: "thread" });
  // Every attempt at this override uses one id, so a retry after a lost reply never adds a second.
  const [entryId] = useState(randomUUID);
  const [text, setText] = useState("");
  const [labelDraft, setLabelDraft] = useState("");
  const [coversDraft, setCoversDraft] = useState("");
  const [expiry, setExpiry] = useState<DecisionExpiry | null>(() =>
    decisionExpiryFromChoice("week", Date.now()),
  );
  const [sendNow, setSendNow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [report, setReport] = useState<UserOverrideAddReport | null>(null);
  const labelId = useId();
  const coversId = useId();
  const sendId = useId();
  // The contract refuses invisible characters, which pastes often carry.
  const wording = withoutInvisibleCharacters(text).trim();
  const label = withoutInvisibleCharacters(labelDraft).trim();
  const covers = withoutInvisibleCharacters(coversDraft).trim();

  async function submit() {
    if (busy || !canAdd || expiry?.kind !== "date" || wording === "" || covers === "") return;
    setBusy(true);
    const input = userOverrideAddRequest(threadId, entryId, {
      label,
      text: wording,
      appliesTo: covers,
      until: expiry.at,
      scope: scopeChoice.chosen.scope,
      wideningCount: scopeChoice.wideningCount,
      sendImmediately: sendNow,
    });
    const result = await add({ environmentId, input });
    setBusy(false);
    if (result._tag === "Success") {
      const outcome = userOverrideAddReport(input, result.value);
      onAdded(result.value, outcome !== null);
      if (outcome === null) return onClose();
      return setReport(outcome);
    }
    if (reachChanged(result.cause)) {
      scopeChoice.reconfirm();
      onReachChanged();
    }
    const failure = userOverrideAddFailure(Cause.squash(result.cause));
    setRefusal(failure.message ?? formatEnvironmentQueryError(result.cause));
  }

  if (report !== null)
    return <OverrideAddedReport threadRef={threadRef} report={report} onClose={onClose} />;

  return (
    <section aria-label="Add override" className="flex flex-col gap-2 border-b p-2.5 text-xs">
      <CardReasonForm
        label="Override"
        showLabel
        value={text}
        maxLength={USER_OVERRIDE_LIMITS.text}
        disabled={
          !canAdd ||
          busy ||
          scopeChoice.pending !== undefined ||
          wording === "" ||
          covers === "" ||
          expiry === null
        }
        placeholder="What agents should do differently, and why, in your words"
        submitLabel="Add override"
        onChange={setText}
        onCancel={onClose}
        onSave={() => void submit()}
      >
        <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 [&>dd]:min-w-0 [&>dt]:text-muted-foreground">
          <dt>
            <Label htmlFor={coversId}>Covers</Label>
          </dt>
          <dd>
            <Input
              id={coversId}
              size="sm"
              placeholder="What it is about, such as test runs"
              value={coversDraft}
              maxLength={USER_OVERRIDE_LIMITS.appliesTo}
              disabled={!canAdd || busy}
              onChange={(event) => setCoversDraft(event.target.value)}
            />
          </dd>
          <dt>
            <Label htmlFor={labelId}>Title</Label>
          </dt>
          <dd>
            <Input
              id={labelId}
              size="sm"
              placeholder="Optional; its first line when blank"
              value={labelDraft}
              maxLength={USER_OVERRIDE_LIMITS.label}
              disabled={!canAdd || busy}
              onChange={(event) => setLabelDraft(event.target.value)}
            />
          </dd>
          <dt>Applies to</dt>
          <dd>
            <DecisionScopeSelect choice={scopeChoice} disabled={!canAdd || busy} />
          </dd>
          <dt>Ends</dt>
          <dd>
            <ExpiryPicker
              original={undefined}
              requiresEnd
              disabled={!canAdd || busy}
              onChange={setExpiry}
            />
          </dd>
        </dl>
        <DecisionWidenPrompt choice={scopeChoice} />
        <div className="flex items-start gap-2">
          <Checkbox
            id={sendId}
            className="mt-0.5"
            checked={sendNow}
            disabled={!canAdd || busy}
            onCheckedChange={(checked) => setSendNow(checked === true)}
            aria-describedby={`${sendId}-help`}
          />
          <div className="flex min-w-0 flex-col gap-0.5">
            <Label htmlFor={sendId}>{SEND_IMMEDIATELY_LABEL}</Label>
            <p id={`${sendId}-help`} className="text-muted-foreground wrap-anywhere">
              {SEND_IMMEDIATELY_HELP}
            </p>
          </div>
        </div>
        <Refusal message={refusal} />
      </CardReasonForm>
    </section>
  );
}

/** What adding an override did beyond saving it, kept until the user closes it. */
function OverrideAddedReport({
  threadRef,
  report,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly report: UserOverrideAddReport;
  readonly onClose: () => void;
}) {
  return (
    <section
      aria-label="Override added"
      aria-live="polite"
      className="flex flex-col gap-1.5 border-b p-2.5 text-xs"
    >
      <p className="font-medium">Override added</p>
      {report.notes.map((note) =>
        report.attention ? (
          <DecisionWarning key={note}>
            <p>{note}</p>
          </DecisionWarning>
        ) : (
          <p key={note} className="text-muted-foreground wrap-anywhere">
            {note}
          </p>
        ),
      )}
      {report.threads.length === 0 ? null : (
        <ul aria-label="Immediate send by thread" className="flex flex-col gap-1">
          {report.threads.map(({ threadId, outcome, detail }) => (
            <li key={threadId} className="flex min-w-0 flex-col">
              <OutcomeThreadName threadRef={scopeThreadRef(threadRef.environmentId, threadId)} />
              <span
                className={
                  outcome === "steered"
                    ? "text-muted-foreground wrap-anywhere"
                    : "text-warning-foreground wrap-anywhere"
                }
              >
                {detail}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div>
        <Button size="xs" variant="outline" onClick={onClose}>
          Done
        </Button>
      </div>
    </section>
  );
}

function OutcomeThreadName({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const title = useThreadShell(threadRef)?.title;
  return (
    <span className="font-medium wrap-anywhere">
      {title === undefined ? "A thread you can’t see here" : withoutInvisibleCharacters(title)}
    </span>
  );
}

/**
 * Rewords a decision in force. The server saves the wording as a new decision that replaces this
 * one at the same scope and end date, and refuses if the decision changed since it was opened.
 */
export function EditDecisionForm({
  decision,
  threadRef,
  onChanged,
  onStale,
  onCancel,
}: {
  readonly decision: Decision;
  readonly threadRef: ScopedThreadRef;
  readonly onChanged: (decision: Decision) => void;
  /** The server refused the edit, so what is in force needs reading again. */
  readonly onStale: () => void;
  readonly onCancel: () => void;
}) {
  const { environmentId } = threadRef;
  const canCorrect = useAtomValue(decisionsCorrect.permissionAtom(environmentId));
  const correct = useAtomCommand(decisionsCorrect);
  const [text, setText] = useState(withoutInvisibleCharacters(decision.text));
  const [conditionDraft, setConditionDraft] = useState(
    withoutInvisibleCharacters(decision.condition ?? ""),
  );
  // The decision as the user opened it; the server refuses the edit if it changed since.
  const [seen] = useState(() => ({
    threadId: decision.source.threadId,
    updatedAt: decision.updatedAt,
  }));
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const conditionId = useId();
  const wording = withoutInvisibleCharacters(text).trim();
  const condition = withoutInvisibleCharacters(conditionDraft).trim();
  const unchanged =
    wording === withoutInvisibleCharacters(decision.text).trim() &&
    condition === withoutInvisibleCharacters(decision.condition ?? "").trim();

  async function save() {
    if (busy || !canCorrect || wording === "" || unchanged) return;
    setBusy(true);
    const result = await correct({
      environmentId,
      input: {
        id: decision.id,
        text: wording,
        ...(condition === "" ? {} : { condition }),
        confirmed: seen,
      },
    });
    setBusy(false);
    if (result._tag === "Success") return onChanged(result.value);
    setRefusal(formatEnvironmentQueryError(result.cause));
    onStale();
  }

  return (
    <section
      aria-label={`Edit ${decision.id}`}
      className="mt-1.5 ml-5.5 flex flex-col gap-1.5 rounded-md border bg-muted/30 p-2"
    >
      <CardReasonForm
        label="Decision"
        showLabel
        value={text}
        maxLength={1_000}
        disabled={!canCorrect || busy || wording === "" || unchanged}
        placeholder="What agents should do, in your words"
        submitLabel="Save edit"
        onChange={setText}
        onCancel={onCancel}
        onSave={() => void save()}
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor={conditionId}>Condition</Label>
          <Textarea
            id={conditionId}
            size="sm"
            placeholder="If any"
            value={conditionDraft}
            maxLength={1_000}
            onChange={(event) => setConditionDraft(event.target.value)}
          />
        </div>
        <p className="text-muted-foreground wrap-anywhere">
          {`Saved as a new decision that replaces ${decision.id}, with the same scope and end date. History keeps ${decision.id} as it reads now.`}
        </p>
        <Refusal message={refusal} />
      </CardReasonForm>
    </section>
  );
}

/**
 * Moves a decision in force to another scope. The server records the move as a new decision that
 * replaces this one, so History keeps the reach it had.
 */
export function RescopeDecisionForm({
  decision,
  scopes,
  threadRef,
  onChanged,
  onReachChanged,
  onCancel,
}: {
  readonly decision: Decision;
  readonly scopes: ReadonlyArray<DecisionScopeOption>;
  readonly threadRef: ScopedThreadRef;
  readonly onChanged: (decision: Decision) => void;
  /** The server refused a reach as out of date, so the scopes' counts need reading again. */
  readonly onReachChanged: () => void;
  readonly onCancel: () => void;
}) {
  const { environmentId } = threadRef;
  const canRescope = useAtomValue(decisionsRescope.permissionAtom(environmentId));
  const rescope = useAtomCommand(decisionsRescope);
  return (
    <ScopeChangeForm
      name={decision.id}
      current={decision.scope}
      scopes={scopes}
      canSave={canRescope}
      savedNote={`Saved as a new decision that replaces ${decision.id}, with the same wording and end date. History keeps ${decision.id} at ${decisionScopeLabel(decision.scope)}.`}
      save={(scope, accepted) =>
        rescope({
          environmentId,
          input: { id: decision.id, from: decision.scope, scope, ...accepted },
        })
      }
      onChanged={onChanged}
      onReachChanged={onReachChanged}
      onCancel={onCancel}
    />
  );
}

/**
 * Chooses another scope for something in force, shows who a wider one reaches and who a narrower
 * one drops, and saves it with the reach the user accepted.
 */
export function ScopeChangeForm<A>({
  name,
  current: currentScope,
  scopes,
  canSave,
  savedNote,
  save,
  onChanged,
  onReachChanged,
  onCancel,
}: {
  /** How the form names what it moves, such as "D-4" or an entry's label. */
  readonly name: string;
  readonly current: DecisionScope;
  readonly scopes: ReadonlyArray<DecisionScopeOption>;
  readonly canSave: boolean;
  /** What saving does, shown once another scope is chosen. */
  readonly savedNote: string;
  readonly save: (
    scope: DecisionScope,
    accepted: { readonly widening?: { readonly threadCount: number } },
  ) => Promise<AtomCommandResult<A, unknown>>;
  readonly onChanged: (value: A) => void;
  /** The server refused a reach as out of date, so the scopes' counts need reading again. */
  readonly onReachChanged: () => void;
  readonly onCancel: () => void;
}) {
  const options = scopes.some(
    ({ scope }) => decisionScopeKey(scope) === decisionScopeKey(currentScope),
  )
    ? scopes
    : [{ scope: currentScope, threadCount: 0 }, ...scopes];
  const scopeChoice = useDecisionScopeChoice(options, currentScope);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const current = options.find(
    ({ scope }) => decisionScopeKey(scope) === decisionScopeKey(currentScope),
  )!;
  const { chosen, pending } = scopeChoice;
  const unchanged = decisionScopeKey(chosen.scope) === decisionScopeKey(currentScope);
  const narrows = decisionScopeWidens(chosen.scope, currentScope);
  const dropped = current.threadCount - chosen.threadCount;

  async function submit() {
    if (busy || !canSave || unchanged || pending !== undefined) return;
    setBusy(true);
    const result = await save(chosen.scope, widening(currentScope, scopeChoice));
    setBusy(false);
    if (result._tag === "Success") return onChanged(result.value);
    if (reachChanged(result.cause)) {
      scopeChoice.reconfirm();
      onReachChanged();
    }
    setRefusal(formatEnvironmentQueryError(result.cause));
  }

  return (
    <div
      role="group"
      aria-label={`Change the scope of ${name}`}
      className="mt-1.5 ml-5.5 flex flex-col gap-1.5 rounded-md border bg-muted/30 p-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-muted-foreground">Applies to</span>
        <DecisionScopeSelect choice={scopeChoice} disabled={!canSave || busy} />
      </div>
      <DecisionWidenPrompt choice={scopeChoice} />
      {narrows ? (
        <DecisionWarning>
          <p>
            {dropped > 0
              ? `${threads(dropped)} stop receiving it from their next turn.`
              : "Threads outside the new scope stop receiving it from their next turn."}
          </p>
        </DecisionWarning>
      ) : null}
      <p className="text-muted-foreground wrap-anywhere">
        {unchanged
          ? `Choose where ${name} applies instead of ${decisionScopeLabel(currentScope)}.`
          : savedNote}
      </p>
      <Refusal message={refusal} />
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="xs"
          disabled={!canSave || busy || unchanged || pending !== undefined}
          onClick={() => void submit()}
        >
          Change scope
        </Button>
        <Button size="xs" variant="ghost-muted" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
