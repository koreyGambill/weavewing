import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  GoalDecisionId,
  MAX_GOAL_DECISIONS,
  type EnvironmentId,
  type GoalDecision,
  type GoalDecisionBasis,
  type GoalDecisionInput,
  type Group,
  type GroupId,
  type ScopedThreadRef,
} from "@weave/contracts";
import { DECISION_WITHOUT_WORDS } from "@weave/client-runtime/goals";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { randomUUID } from "../../lib/utils";
import { resolveThreadRouteRef } from "../../threadRoutes";
import { flagSourceOpening } from "../flags/flagSource.logic";
import { openWaitingTile } from "../questions/openThreadQuestions";
import { revealQuestionInChat } from "../questions/questionReveal";
import { isPlainClick, ThreadOpenLink, useOpenThread } from "../ThreadOpenLink";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { useSideToolPreferences } from "../SideToolFrame";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ThreadLink } from "./GoalAssignments";
import { recordGoalDecision } from "./GoalDecisions.logic";
import { DecisionMessage } from "./DecisionMessage";
import { goalLinkClass } from "./goalLink";
import { MessageRevealLink } from "./RecordingTurnLink";
import { useDecisionBasis, useGoalMutation } from "./state";

const kinds = { product: "Product", design: "Design", engineering: "Engineering" };
const attribution = { user: "User", agent: "Agent" };
const fields = [
  ["rationale", "Reason"],
  ["alternative", "Rejected alternative (optional)"],
  ["reconsiderWhen", "Revisit when (optional)"],
] as const;

type ThreadNames = readonly Pick<EnvironmentThreadShell, "environmentId" | "id" | "title">[];

function threadTitle(thread: ScopedThreadRef, threads: ThreadNames) {
  return threads.find(
    (candidate) =>
      candidate.environmentId === thread.environmentId && candidate.id === thread.threadId,
  )?.title;
}

function DecisionThread({ thread, threads }: { thread: ScopedThreadRef; threads: ThreadNames }) {
  const title = threadTitle(thread, threads);
  return title === undefined ? "Thread unavailable" : <ThreadLink thread={thread} title={title} />;
}

/**
 * Scrolls the source thread's chat to the question's card: here when that thread is the one on
 * screen, otherwise after opening it beside the current chat or on its route. The href is the
 * thread, so a modified click still reaches it.
 */
function QuestionSourceLink({
  thread,
  questionRef,
}: {
  thread: ScopedThreadRef;
  questionRef: string;
}) {
  const router = useRouter();
  const openThread = useOpenThread();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ThreadOpenLink
            className="hover:underline"
            thread={thread}
            onClick={(event) => {
              if (!isPlainClick(event)) return;
              event.preventDefault();
              const host = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
              const key = scopedThreadKey(thread);
              if (flagSourceOpening(host, thread) === "in-place") {
                revealQuestionInChat(key, questionRef, () => openWaitingTile(thread));
                return;
              }
              openThread(thread);
              revealQuestionInChat(key, questionRef);
            }}
          >
            {questionRef}
          </ThreadOpenLink>
        }
      />
      <TooltipPopup>Shows the question the recorder cited as this decision's source.</TooltipPopup>
    </Tooltip>
  );
}

function DecisionSource({
  source,
  threads,
}: {
  source: NonNullable<GoalDecision["source"]>;
  threads: ThreadNames;
}) {
  const { questionRef, messageId } = source;
  const thread = { environmentId: source.environmentId, threadId: source.threadId };
  const title = threadTitle(thread, threads);
  if (title === undefined)
    return [questionRef, messageId && "Source message", "Thread unavailable"]
      .filter(Boolean)
      .join(" · ");
  return (
    <>
      {questionRef && (
        <>
          <QuestionSourceLink thread={thread} questionRef={questionRef} />{" "}
          <span aria-hidden>·</span>{" "}
        </>
      )}
      {messageId && (
        <>
          <MessageRevealLink
            thread={thread}
            messageId={messageId}
            tooltip="Opens the message the recorder cited as this decision's source."
          >
            Source message
          </MessageRevealLink>{" "}
          <span aria-hidden>·</span>{" "}
        </>
      )}
      <ThreadLink thread={thread} title={title} />
    </>
  );
}

/** The user's message behind a decision that an agent recorded as theirs, or that none is known. */
export function DecisionBasis({
  basis: { state, message },
  source,
}: {
  basis: GoalDecisionBasis;
  source?: GoalDecision["source"];
}) {
  // A source that isn't the user's still opens, so that they can see what the agent named.
  const named = message ?? (state === "not_yours" ? source : undefined);
  const link = named && (named.messageId || source?.questionRef) && (
    <>
      {" "}
      {message && <span aria-hidden>· </span>}
      <span className={goalLinkClass}>
        {named.messageId ? (
          <MessageRevealLink
            thread={message?.thread ?? source!}
            messageId={named.messageId}
            tooltip="Shows the message in its thread"
          >
            Go to the message
          </MessageRevealLink>
        ) : (
          <QuestionSourceLink thread={source!} questionRef={source!.questionRef!} />
        )}
      </span>
    </>
  );
  if (state !== "yours")
    return (
      <p>
        {DECISION_WITHOUT_WORDS[state]}
        {link}
      </p>
    );
  if (message === null) return null;
  const answer = message.text === "" && message.answers.length > 0;
  return (
    <figure className="space-y-1">
      <figcaption className="text-muted-foreground">
        {answer ? "Your answer" : "Your message"}
        {link}
      </figcaption>
      <DecisionMessage message={message} />
    </figure>
  );
}

export function GoalDecisionRecord({
  record,
  threads,
  goal,
  relative = false,
}: {
  record: GoalDecision;
  /** Looks up what the decision rests on. Left out for a version that no longer holds. */
  goal?: { environmentId: EnvironmentId; goalId: GroupId };
  threads: ThreadNames;
  /** Shows its age, as a timeline does, instead of the exact time. */
  relative?: boolean;
}) {
  const utc = useSideToolPreferences((state) => state.utc);
  const reported = record.decidedBy === "user" && record.recordedBy.kind !== "user";
  const basis = useDecisionBasis(reported ? goal : undefined, record);
  const date = new Date(record.recordedAt);
  return (
    <div className="min-w-0 space-y-1 wrap-anywhere text-xs text-foreground">
      <p className="text-muted-foreground">
        {kinds[record.kind]} · Version {record.version}
        {record.withdrawn && " · Withdrawn"} ·{" "}
        <Tooltip>
          <TooltipTrigger
            render={
              <time dateTime={record.recordedAt}>
                {relative ? (
                  <RelativeTime timestamp={record.recordedAt} />
                ) : (
                  date.toLocaleString(
                    undefined,
                    utc ? { timeZone: "UTC", timeZoneName: "short" } : undefined,
                  )
                )}
              </time>
            }
          />
          <TooltipPopup>{relative ? date.toLocaleString() : date.toISOString()}</TooltipPopup>
        </Tooltip>
      </p>
      <p className="font-medium whitespace-pre-wrap">{record.choice}</p>
      {basis && <DecisionBasis basis={basis} source={record.source} />}
      <dl className="space-y-1">
        {fields.map(
          ([key, label]) =>
            record[key] && (
              <div key={key}>
                <dt className="font-medium">{label.replace(" (optional)", "")}</dt>
                <dd className="whitespace-pre-wrap">{record[key]}</dd>
              </div>
            ),
        )}
        <div className="text-muted-foreground">
          <dt className="inline">Decided by </dt>
          <dd className="inline">
            {attribution[record.decidedBy]}
            {record.decidedBy === "user" && record.recordedBy.kind === "thread"
              ? " (reported by agent)"
              : null}
          </dd>{" "}
          <span aria-hidden>·</span> <dt className="inline">Recorded by </dt>
          <dd className="inline">
            {record.recordedBy.kind === "user" ? (
              "A user"
            ) : record.recordedBy.kind === "thread" ? (
              <DecisionThread thread={record.recordedBy} threads={threads} />
            ) : (
              "Transferred record"
            )}
          </dd>
        </div>
        {record.source && !basis && (
          <div className="text-muted-foreground">
            <dt className="inline">Decision source · </dt>
            <dd className="inline">
              <DecisionSource source={record.source} threads={threads} />
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}

export function GoalDecisions({
  goal,
  environmentId,
  threads,
}: {
  goal: Group;
  environmentId: EnvironmentId;
  threads: ThreadNames;
}) {
  const mutation = useGoalMutation(environmentId);
  const [draft, setDraft] = useState<{
    id: GoalDecisionId;
    version: number;
    decision: GoalDecisionInput;
  } | null>(null);
  const records = [...(goal.decisions ?? [])].sort(
    (a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt),
  );
  const latest = records.find((record) => record.id === draft?.id);
  const latestVersion = latest?.version ?? 0;
  const stale = draft !== null && latestVersion !== draft.version;
  const canAdd = mutation.allowed && records.length < MAX_GOAL_DECISIONS;

  function edit(record?: GoalDecision) {
    mutation.clearError();
    setDraft({
      id: record?.id ?? GoalDecisionId.make(randomUUID()),
      version: record?.version ?? 0,
      decision: record ?? { kind: "product", choice: "", rationale: "", decidedBy: "user" },
    });
  }

  function update(patch: Partial<GoalDecisionInput>) {
    setDraft(
      (previous) => previous && { ...previous, decision: { ...previous.decision, ...patch } },
    );
  }

  if (records.length === 0 && !canAdd && !draft) return null;

  return (
    <section aria-label="Decisions" className="text-xs">
      <div className="space-y-2">
        <ul className="divide-y divide-border empty:hidden">
          {records.map((record) => (
            <li key={record.id} className="space-y-1 py-2 wrap-anywhere">
              <GoalDecisionRecord
                record={record}
                threads={threads}
                goal={{ environmentId, goalId: goal.id }}
                relative
              />
              {mutation.allowed && !draft && (
                <div className="flex gap-1">
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={mutation.pending}
                    onClick={() => edit(record)}
                  >
                    {record.withdrawn ? "Restore" : "Edit"}
                  </Button>
                  {!record.withdrawn && (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={mutation.pending}
                      onClick={() =>
                        void mutation.change({
                          type: "group.withdraw-decision",
                          groupId: goal.id,
                          decisionId: record.id,
                          expectedVersion: record.version,
                        })
                      }
                    >
                      Withdraw
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
        {canAdd && !draft && (
          <Button size="xs" variant="ghost" disabled={mutation.pending} onClick={() => edit()}>
            Add decision
          </Button>
        )}
        {draft && (
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              const command = recordGoalDecision(goal.id, draft, latestVersion, draft.decision);
              if (command && (await mutation.change(command))) setDraft(null);
            }}
          >
            <fieldset className="space-y-2" disabled={mutation.pending}>
              <div className="flex flex-wrap gap-2">
                <Select
                  items={kinds}
                  value={draft.decision.kind}
                  onValueChange={(kind) => kind && update({ kind })}
                >
                  <SelectTrigger aria-label="Category">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {Object.entries(kinds).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Select
                  items={attribution}
                  value={draft.decision.decidedBy}
                  onValueChange={(decidedBy) => decidedBy && update({ decidedBy })}
                >
                  <SelectTrigger aria-label="Attribution">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {Object.entries(attribution).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <label className="block">
                Choice
                <Input
                  required
                  maxLength={512}
                  value={draft.decision.choice}
                  onChange={(event) => update({ choice: event.target.value })}
                />
              </label>
              {fields.map(([key, label]) => (
                <label key={key} className="block">
                  {label}
                  <Textarea
                    required={key === "rationale"}
                    maxLength={1000}
                    rows={2}
                    value={draft.decision[key] ?? ""}
                    onChange={(event) => update({ [key]: event.target.value })}
                  />
                </label>
              ))}
              {stale && (
                <p role="alert">
                  This decision changed while you were editing. Your draft is still here. Review the
                  latest version above before applying your draft to it.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {stale && latest && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={!mutation.allowed || mutation.pending}
                    onClick={() => {
                      mutation.clearError();
                      const { source: _previousSource, ...decision } = draft.decision;
                      setDraft({
                        ...draft,
                        version: latest.version,
                        decision: {
                          ...decision,
                          ...(latest.source ? { source: latest.source } : {}),
                        },
                      });
                    }}
                  >
                    Use version {latest.version} as base
                  </Button>
                )}
                <Button
                  type="submit"
                  size="xs"
                  disabled={
                    stale ||
                    !mutation.allowed ||
                    mutation.pending ||
                    !draft.decision.choice.trim() ||
                    !draft.decision.rationale.trim()
                  }
                >
                  {latest?.withdrawn ? "Restore decision" : "Save decision"}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={mutation.pending}
                  onClick={() => {
                    mutation.clearError();
                    setDraft(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </fieldset>
          </form>
        )}
        {mutation.error && <p role="alert">{mutation.error}</p>}
      </div>
    </section>
  );
}
