import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  AuthOrchestrationReadScope,
  decisionScopeLabel,
  type Decision,
  type DecisionExpiry,
  type DecisionScopeOption,
  type ScopedThreadRef,
  withoutInvisibleCharacters,
} from "@weave/contracts";
import { ScaleIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { revealQuestionInChat } from "../questions/questionReveal";
import {
  CardReasonForm,
  HelpButton,
  ThreadCard,
  ThreadCardClosedLine,
  ThreadCardHeading,
} from "../questions/ThreadCardShell";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import {
  DECISION_STATE_LABEL,
  currentDecision,
  decisionExpiryLabel,
  decisionNarrowWarning,
  decisionScopeKey,
} from "@weave/client-runtime/decisions";
import {
  decisionsConfirm,
  decisionsCorrect,
  decisionsDiscard,
  decisionsList,
  decisionsWithdraw,
} from "./decisionState";
import { useDockedToolClearanceRef } from "../dockedToolClearance";
import { EditDecisionForm } from "./DecisionEditors";
import { ExpiryPicker } from "./ExpiryPicker";
import {
  DecisionScopeSelect,
  DecisionWarning,
  DecisionWidenPrompt,
  useDecisionScopeChoice,
} from "./DecisionScopeChoice";

const decisionElementId = (id: string) => `decision-${id}`;

/** The card of the decision one `decision_record` call wrote, where the agent recorded it. */
export function DecisionTimelineRow({
  threadRef,
  decisionId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly decisionId: string;
}) {
  const { environmentId, threadId } = threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    canRead ? decisionsList({ environmentId, input: { threadId } }) : null,
  );
  const recorded = query.data?.decisions.find((entry) => entry.id === decisionId);
  // An edit's replacement has no card of its own, so this card follows replacements to the
  // decision that now stands for the one it recorded.
  const decision =
    recorded && query.data ? currentDecision(recorded, query.data.decisions) : undefined;
  const dockedToolClearanceRef = useDockedToolClearanceRef();
  return (
    <div ref={dockedToolClearanceRef} className="docked-tool-clearance">
      <div className="flex min-w-0 flex-col px-1 py-0.5">
        {decision && query.data ? (
          decision.state === "awaiting" ? (
            <AwaitingDecisionCard
              key={decision.updatedAt}
              elementId={decisionElementId(decision.id)}
              decision={decision}
              scopes={query.data.scopes}
              replaces={query.data.replaced.find(({ id }) => id === decision.replaces)}
              threadRef={threadRef}
              onChanged={query.refresh}
            />
          ) : (
            <SettledDecisionLine
              key={decision.id}
              elementId={decisionElementId(decisionId)}
              decision={decision}
              recordedAs={decision.id === decisionId ? undefined : decisionId}
              threadRef={threadRef}
              onChanged={query.refresh}
            />
          )
        ) : (
          <p
            id={decisionElementId(decisionId)}
            role="status"
            className="rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground"
          >
            {query.data
              ? `${decisionId} is no longer available.`
              : (query.error ?? `Loading ${decisionId}…`)}
          </p>
        )}
      </div>
    </div>
  );
}

function decisionIdFacts(decision: Decision) {
  return {
    kind: "decision",
    askedAt: decision.createdAt,
    state: DECISION_STATE_LABEL[decision.state],
  } as const;
}

function DecisionHeading({ decision, waiting }: { decision: Decision; waiting: boolean }) {
  return (
    <span className="flex min-w-52 flex-1 items-center gap-2">
      <ScaleIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <ThreadCardHeading
        refLabel={decision.id}
        idFacts={decisionIdFacts(decision)}
        title="Decision"
        editable={waiting}
      />
    </span>
  );
}

function DecisionSource({
  decision,
  threadRef,
}: {
  decision: Decision;
  threadRef: ScopedThreadRef;
}) {
  const { questionId } = decision.source;
  if (questionId === undefined) return <span>Your answer</span>;
  return (
    <Button
      variant="link"
      size="micro"
      onClick={() => revealQuestionInChat(scopedThreadKey(threadRef), questionId)}
    >
      Your answer to {questionId}
    </Button>
  );
}

function DecisionCondition({
  condition,
  className,
}: {
  readonly condition: string;
  readonly className?: string;
}) {
  return (
    <blockquote
      className={cn("border-l-2 border-border pl-2 text-xs text-muted-foreground", className)}
    >
      Your condition: <q className="text-foreground">{condition}</q>
    </blockquote>
  );
}

function DecisionFields({ children }: { children: ReactNode }) {
  return (
    <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 text-xs [&>dt]:text-muted-foreground [&>dd]:min-w-0">
      {children}
    </dl>
  );
}

/** A decision awaiting the user, with Confirm, Edit and Discard and its scope and expiry. */
export function AwaitingDecisionCard({
  elementId,
  decision,
  scopes,
  replaces,
  threadRef,
  onChanged,
}: {
  /** The card's element id, for revealing it in the chat; unset where it shows a second time. */
  readonly elementId: string | undefined;
  readonly decision: Decision;
  readonly scopes: ReadonlyArray<DecisionScopeOption>;
  /** The decision this one replaces once confirmed. */
  readonly replaces: Decision | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly onChanged: () => void;
}) {
  const { environmentId } = threadRef;
  const canConfirm = useAtomValue(decisionsConfirm.permissionAtom(environmentId));
  const canCorrect = useAtomValue(decisionsCorrect.permissionAtom(environmentId));
  const canDiscard = useAtomValue(decisionsDiscard.permissionAtom(environmentId));
  const confirm = useAtomCommand(decisionsConfirm);
  const correct = useAtomCommand(decisionsCorrect);
  const discard = useAtomCommand(decisionsDiscard);
  const options = scopes.some(
    ({ scope }) => decisionScopeKey(scope) === decisionScopeKey(decision.scope),
  )
    ? scopes
    : [{ scope: decision.scope, threadCount: 0 }, ...scopes];
  const scopeChoice = useDecisionScopeChoice(options, decision.scope);
  // An agent's end date stays exactly as proposed unless the user picks another.
  const [expiry, setExpiry] = useState<DecisionExpiry | null>(decision.expiry);
  const [correction, setCorrection] = useState<string | null>(null);
  const [conditionDraft, setConditionDraft] = useState(decision.condition ?? "");
  const [busy, setBusy] = useState(false);
  const conditionFieldId = useId();
  const { chosen, pending } = scopeChoice;
  const narrowing = decisionNarrowWarning(chosen.scope, replaces);
  const choice = { scope: chosen.scope, expiry: expiry ?? decision.expiry };
  // The contract refuses invisible characters; a paste often carries them, so the user's own
  // wording drops them here rather than failing on save.
  const wording = withoutInvisibleCharacters(correction ?? "").trim();
  const condition = withoutInvisibleCharacters(conditionDraft).trim();

  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    await action();
    setBusy(false);
    onChanged();
  }

  return (
    <ThreadCard
      id={elementId}
      label={`${decision.id}: decision awaiting your confirmation`}
      waiting
      heading={<DecisionHeading decision={decision} waiting />}
      controls={
        <Badge variant="info-outline" size="sm">
          {DECISION_STATE_LABEL.awaiting}
        </Badge>
      }
    >
      {correction === null ? (
        <p className="text-sm leading-relaxed break-words">{decision.text}</p>
      ) : (
        <CardReasonForm
          label="Decision"
          showLabel
          value={correction}
          maxLength={1_000}
          disabled={busy || pending !== undefined || wording === "" || expiry === null}
          placeholder="Write the decision as you want it recorded"
          submitLabel="Save and confirm"
          onChange={setCorrection}
          onCancel={() => setCorrection(null)}
          onSave={() =>
            void run(() =>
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
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor={conditionFieldId}>Condition</Label>
            <Textarea
              id={conditionFieldId}
              size="sm"
              placeholder="If any"
              value={conditionDraft}
              maxLength={1_000}
              onChange={(event) => setConditionDraft(event.target.value)}
            />
          </div>
        </CardReasonForm>
      )}
      {decision.condition === undefined || correction !== null ? null : (
        <DecisionCondition condition={decision.condition} />
      )}
      <DecisionFields>
        <dt>Applies to</dt>
        <dd>
          <DecisionScopeSelect choice={scopeChoice} disabled={!canConfirm || busy} />
        </dd>
        <dt>Until</dt>
        <dd>
          <ExpiryPicker
            original={decision.expiry}
            disabled={!canConfirm || busy}
            onChange={setExpiry}
          />
        </dd>
        {decision.replaces === undefined ? null : (
          <>
            <dt>Replaces</dt>
            <dd className="break-words">
              {replaces === undefined
                ? decision.replaces
                : `${replaces.id} (${decisionScopeLabel(replaces.scope)}): ${replaces.text}`}
            </dd>
          </>
        )}
        <dt>From</dt>
        <dd>
          <DecisionSource decision={decision} threadRef={threadRef} />
        </dd>
      </DecisionFields>
      {narrowing === null ? null : (
        <DecisionWarning>
          <p>{narrowing}</p>
        </DecisionWarning>
      )}
      <DecisionWidenPrompt choice={scopeChoice} />
      {correction === null ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <HelpButton
            help="The decision takes effect, with the scope and expiry shown here."
            variant="default"
            disabled={!canConfirm || busy || pending !== undefined || expiry === null}
            onClick={() =>
              void run(() => confirm({ environmentId, input: { id: decision.id, ...choice } }))
            }
          >
            Confirm
          </HelpButton>
          <HelpButton
            help="Rewrite it in your own words; your wording takes effect when you save."
            disabled={!canCorrect || busy || pending !== undefined}
            onClick={() => {
              setCorrection(decision.text);
              setConditionDraft(decision.condition ?? "");
            }}
          >
            Edit
          </HelpButton>
          <span className="flex-1" />
          <HelpButton
            help="Drop it without recording anything."
            variant="ghost-muted"
            disabled={!canDiscard || busy}
            onClick={() => void run(() => discard({ environmentId, input: { id: decision.id } }))}
          >
            Discard
          </HelpButton>
        </div>
      ) : null}
    </ThreadCard>
  );
}

/** Takes a confirmed decision out of force, for the threads it reaches from their next turn. */
function WithdrawDecisionButton({
  decision,
  threadRef,
  onChanged,
}: {
  readonly decision: Decision;
  readonly threadRef: ScopedThreadRef;
  readonly onChanged: () => void;
}) {
  const { environmentId } = threadRef;
  const canWithdraw = useAtomValue(decisionsWithdraw.permissionAtom(environmentId));
  const withdraw = useAtomCommand(decisionsWithdraw);
  const [busy, setBusy] = useState(false);
  if (decision.state !== "confirmed" || !canWithdraw) return null;
  return (
    <HelpButton
      help="Stop applying it; threads it reaches drop it from their next turn."
      variant="ghost-muted"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void withdraw({ environmentId, input: { id: decision.id } }).then(() => {
          setBusy(false);
          onChanged();
        });
      }}
    >
      Withdraw
    </HelpButton>
  );
}

function SettledDecisionLine({
  elementId,
  decision,
  recordedAs,
  threadRef,
  onChanged,
}: {
  readonly elementId: string;
  readonly decision: Decision;
  /** The decision this card recorded, when `decision` has since replaced it. */
  readonly recordedAs: string | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly onChanged: () => void;
}) {
  const canCorrect = useAtomValue(decisionsCorrect.permissionAtom(threadRef.environmentId));
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const actions = (
    <>
      {decision.state === "confirmed" && canCorrect && !editing ? (
        <HelpButton
          help="Reword it; your wording replaces it at the same scope and end date."
          variant="ghost-muted"
          aria-label={`Edit ${decision.id}`}
          onClick={() => {
            setExpanded(true);
            setEditing(true);
          }}
        >
          Edit
        </HelpButton>
      ) : null}
      <WithdrawDecisionButton decision={decision} threadRef={threadRef} onChanged={onChanged} />
    </>
  );
  const label = `${decision.id}: ${DECISION_STATE_LABEL[decision.state]} decision`;
  const outcome = [
    decision.state === "confirmed"
      ? `${decisionScopeLabel(decision.scope)} · ${decisionExpiryLabel(decision.expiry)}`
      : decision.state === "replaced" && decision.replacedBy !== undefined
        ? `Replaced by ${decision.replacedBy}`
        : DECISION_STATE_LABEL[decision.state],
    ...(recordedAs === undefined ? [] : [`Current version of ${recordedAs}`]),
  ].join(" · ");
  if (!expanded) {
    return (
      <ThreadCardClosedLine
        id={elementId}
        label={label}
        refLabel={decision.id}
        idFacts={decisionIdFacts(decision)}
        title={decision.text}
        outcome={outcome}
        onExpand={() => setExpanded(true)}
        detail={
          decision.state === "confirmed" && decision.condition !== undefined ? (
            <DecisionCondition condition={decision.condition} className="mt-1 break-words" />
          ) : undefined
        }
      >
        {actions}
      </ThreadCardClosedLine>
    );
  }
  return (
    <ThreadCard
      id={elementId}
      label={label}
      waiting={false}
      heading={<DecisionHeading decision={decision} waiting={false} />}
      onCollapse={() => {
        setExpanded(false);
        setEditing(false);
      }}
      controls={
        <Badge variant={decision.state === "confirmed" ? "success-outline" : "outline"} size="sm">
          {DECISION_STATE_LABEL[decision.state]}
        </Badge>
      }
    >
      <p className="text-sm leading-relaxed break-words">{decision.text}</p>
      {decision.condition === undefined ? null : (
        <DecisionCondition condition={decision.condition} />
      )}
      <DecisionFields>
        <dt>Applies to</dt>
        <dd>{decisionScopeLabel(decision.scope)}</dd>
        <dt>Until</dt>
        <dd>{decisionExpiryLabel(decision.expiry)}</dd>
        {decision.replaces === undefined ? null : (
          <>
            <dt>Replaces</dt>
            <dd>{decision.replaces}</dd>
          </>
        )}
        <dt>From</dt>
        <dd>
          <DecisionSource decision={decision} threadRef={threadRef} />
        </dd>
        {recordedAs === undefined ? null : (
          <>
            <dt>Recorded as</dt>
            <dd>{recordedAs}</dd>
          </>
        )}
      </DecisionFields>
      {editing && decision.state === "confirmed" ? (
        <EditDecisionForm
          decision={decision}
          threadRef={threadRef}
          onChanged={() => {
            setEditing(false);
            onChanged();
          }}
          onStale={onChanged}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">{actions}</div>
      )}
    </ThreadCard>
  );
}
