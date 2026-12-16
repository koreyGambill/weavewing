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
  withoutInvisibleCharacters,
} from "@weave/contracts";
import { decisionExpiryFromChoice, decisionScopeKey } from "@weave/client-runtime/decisions";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { useId, useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { CardReasonForm } from "../questions/ThreadCardShell";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import {
  type DecisionScopeChoice,
  DecisionScopeSelect,
  DecisionWarning,
  DecisionWidenPrompt,
  useDecisionScopeChoice,
} from "./DecisionScopeChoice";
import { decisionsAuthor, decisionsCorrect, decisionsRescope } from "./decisionState";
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
 * The user's own override: a temporary exception with a scope and an end, in force once added. It
 * always ends, so it never becomes permanent guidance; a scope beyond this thread asks first.
 */
export function AddOverrideForm({
  threadRef,
  scopes,
  onAdded,
  onReachChanged,
  onCancel,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly scopes: ReadonlyArray<DecisionScopeOption>;
  readonly onAdded: (decision: Decision) => void;
  /** The server refused a reach as out of date, so the scopes' counts need reading again. */
  readonly onReachChanged: () => void;
  readonly onCancel: () => void;
}) {
  const { environmentId, threadId } = threadRef;
  const canAuthor = useAtomValue(decisionsAuthor.permissionAtom(environmentId));
  const author = useAtomCommand(decisionsAuthor);
  const scopeChoice = useDecisionScopeChoice(scopes, { kind: "thread" });
  const [text, setText] = useState("");
  const [conditionDraft, setConditionDraft] = useState("");
  const [expiry, setExpiry] = useState<DecisionExpiry | null>(() =>
    decisionExpiryFromChoice("week", Date.now()),
  );
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const conditionId = useId();
  // The contract refuses invisible characters, which pastes often carry.
  const wording = withoutInvisibleCharacters(text).trim();
  const condition = withoutInvisibleCharacters(conditionDraft).trim();

  async function add() {
    if (busy || !canAuthor || expiry === null) return;
    setBusy(true);
    const result = await author({
      environmentId,
      input: {
        threadId,
        text: wording,
        ...(condition === "" ? {} : { condition }),
        scope: scopeChoice.chosen.scope,
        expiry,
        ...widening({ kind: "thread" }, scopeChoice),
      },
    });
    setBusy(false);
    if (result._tag === "Success") return onAdded(result.value);
    if (reachChanged(result.cause)) {
      scopeChoice.reconfirm();
      onReachChanged();
    }
    setRefusal(formatEnvironmentQueryError(result.cause));
  }

  return (
    <section aria-label="Add override" className="flex flex-col gap-2 border-b p-2.5 text-xs">
      <CardReasonForm
        label="Override"
        showLabel
        value={text}
        maxLength={1_000}
        disabled={
          !canAuthor ||
          busy ||
          scopeChoice.pending !== undefined ||
          wording === "" ||
          expiry === null
        }
        placeholder="What agents should do differently, and why, in your words"
        submitLabel="Add override"
        onChange={setText}
        onCancel={onCancel}
        onSave={() => void add()}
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
        <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 [&>dd]:min-w-0 [&>dt]:text-muted-foreground">
          <dt>Applies to</dt>
          <dd>
            <DecisionScopeSelect choice={scopeChoice} disabled={!canAuthor || busy} />
          </dd>
          <dt>Ends</dt>
          <dd>
            <ExpiryPicker
              original={undefined}
              requiresEnd
              disabled={!canAuthor || busy}
              onChange={setExpiry}
            />
          </dd>
        </dl>
        <DecisionWidenPrompt choice={scopeChoice} />
        <Refusal message={refusal} />
      </CardReasonForm>
    </section>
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
