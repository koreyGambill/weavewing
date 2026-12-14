import { useAtomValue } from "@effect/atom-react";
import {
  type Decision,
  DecisionError,
  decisionScopeLabel,
  decisionScopeWidens,
  type DecisionScopeOption,
  type ScopedThreadRef,
  withoutInvisibleCharacters,
} from "@weave/contracts";
import {
  DECISION_EXPIRY_CHOICES,
  DECISION_EXPIRY_LABEL,
  decisionExpiryFromChoice,
  decisionScopeKey,
} from "@weave/client-runtime/decisions";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { useId, useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { CardReasonForm } from "../questions/ThreadCardShell";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import {
  type DecisionScopeChoice,
  DecisionScopeSelect,
  DecisionWarning,
  DecisionWidenPrompt,
  useDecisionScopeChoice,
} from "./DecisionScopeChoice";
import { decisionsAuthor, decisionsRescope } from "./decisionState";

type PresetExpiry = (typeof DECISION_EXPIRY_CHOICES)[number];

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

/** Whether the server refused a wider scope because its reach changed since the user accepted. */
const reachChanged = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return isDecisionError(error) && error.code === "widen";
};

function Refusal({ message }: { readonly message: string | null }) {
  if (message === null) return null;
  return (
    <p role="alert" className="text-xs text-destructive-foreground wrap-anywhere">
      {message}
    </p>
  );
}

/** The user's own decision, in force once added; a scope beyond this thread asks first. */
export function AddDecisionForm({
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
  const [expiryChoice, setExpiryChoice] = useState<PresetExpiry>("replaced");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const conditionId = useId();
  // The contract refuses invisible characters, which pastes often carry.
  const wording = withoutInvisibleCharacters(text).trim();
  const condition = withoutInvisibleCharacters(conditionDraft).trim();

  async function add() {
    if (busy || !canAuthor) return;
    setBusy(true);
    const result = await author({
      environmentId,
      input: {
        threadId,
        text: wording,
        ...(condition === "" ? {} : { condition }),
        scope: scopeChoice.chosen.scope,
        expiry: decisionExpiryFromChoice(expiryChoice, Date.now()),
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
    <section aria-label="Add decision" className="flex flex-col gap-2 border-b p-2.5 text-xs">
      <CardReasonForm
        label="Decision"
        showLabel
        value={text}
        maxLength={1_000}
        disabled={!canAuthor || busy || scopeChoice.pending !== undefined || wording === ""}
        placeholder="What agents should do, in your words"
        submitLabel="Add decision"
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
          <dt>Until</dt>
          <dd>
            <Select
              value={expiryChoice}
              disabled={!canAuthor || busy}
              onValueChange={(value) => {
                if (value !== null) setExpiryChoice(value);
              }}
              items={DECISION_EXPIRY_CHOICES.map((value) => ({
                value,
                label: DECISION_EXPIRY_LABEL[value],
              }))}
            >
              <SelectTrigger size="xs" className="max-w-full" aria-label="Until">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {DECISION_EXPIRY_CHOICES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {DECISION_EXPIRY_LABEL[value]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </dd>
        </dl>
        <DecisionWidenPrompt choice={scopeChoice} />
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
  const options = scopes.some(
    ({ scope }) => decisionScopeKey(scope) === decisionScopeKey(decision.scope),
  )
    ? scopes
    : [{ scope: decision.scope, threadCount: 0 }, ...scopes];
  const scopeChoice = useDecisionScopeChoice(options, decision.scope);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const current = options.find(
    ({ scope }) => decisionScopeKey(scope) === decisionScopeKey(decision.scope),
  )!;
  const { chosen, pending } = scopeChoice;
  const unchanged = decisionScopeKey(chosen.scope) === decisionScopeKey(decision.scope);
  const narrows = decisionScopeWidens(chosen.scope, decision.scope);
  const dropped = current.threadCount - chosen.threadCount;

  async function save() {
    if (busy || !canRescope || unchanged || pending !== undefined) return;
    setBusy(true);
    const result = await rescope({
      environmentId,
      input: {
        id: decision.id,
        from: decision.scope,
        scope: chosen.scope,
        ...widening(decision.scope, scopeChoice),
      },
    });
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
      aria-label={`Change the scope of ${decision.id}`}
      className="mt-1.5 ml-5.5 flex flex-col gap-1.5 rounded-md border bg-muted/30 p-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-muted-foreground">Applies to</span>
        <DecisionScopeSelect choice={scopeChoice} disabled={!canRescope || busy} />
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
      <p className="text-muted-foreground">
        {unchanged
          ? `Choose where ${decision.id} applies instead of ${decisionScopeLabel(decision.scope)}.`
          : `Saved as a new decision that replaces ${decision.id}, with the same wording and end date. History keeps ${decision.id} at ${decisionScopeLabel(decision.scope)}.`}
      </p>
      <Refusal message={refusal} />
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="xs"
          disabled={!canRescope || busy || unchanged || pending !== undefined}
          onClick={() => void save()}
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
