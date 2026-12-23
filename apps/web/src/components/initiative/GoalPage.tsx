import { useAtomValue } from "@effect/atom-react";
import { goalNoteLead, type GoalBrief } from "@weave/client-runtime/goal-brief";
import type { InitiativeGoalRow } from "@weave/client-runtime/goals";
import { goalCappedFlagThreads, goalFlags } from "@weave/client-runtime/state/thread-flags";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { EnvironmentId, GoalPhase, Group } from "@weave/contracts";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { GoalFlagList } from "../flags/GoalFlagList";
import { goalFlagIndexAtom } from "../flags/threadFlags-web-state";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { AnswerRow, GoalAge, GoalChecks, GoalYou, RunningThreads } from "./GoalAnswers";
import { GoalAssignments } from "./GoalAssignments";
import { GoalCompletion } from "./GoalCompletion";
import { GoalDecisions } from "./GoalDecisions";
import { GoalHistory } from "./GoalHistory";
import { GoalTimeline } from "./GoalMore";
import { GoalPhaseList } from "./GoalPhaseList";
import {
  goalSummary,
  isPicture,
  PHASE_LABEL,
  phaseFiles,
  phaseTone,
  reportParts,
} from "./goalPhases.logic";
import { GoalPictureGallery } from "./GoalPictureGallery";
import { GoalDoubtList } from "./GoalRequestList";
import { GroupDocuments } from "./GroupDocuments";
import { goalPhasesQuery, type useGoalMutation } from "./state";
import { TrackerLink } from "./TrackerLink";

const TABS = ["Phases", "Decisions", "Evidence", "Threads", "Documents", "Flagged"] as const;
type Tab = (typeof TABS)[number];

/** Notes longer than this show their start until the rest is asked for. */
const SUMMARY_CHARS = 320;

function Summary({ text }: { text: string }) {
  const [whole, setWhole] = useState(false);
  if (text === "") return null;
  const long = text.length > SUMMARY_CHARS;
  const lead = goalNoteLead(text);
  return (
    <p className="max-w-[62ch] whitespace-pre-wrap wrap-anywhere select-text">
      {long && !whole ? lead : text}
      {long && (
        <>
          {" "}
          <Button
            size="micro"
            variant="ghost-muted"
            aria-expanded={whole}
            onClick={() => setWhole(!whole)}
          >
            {whole ? "Show less" : "Show all"}
          </Button>
        </>
      )}
    </p>
  );
}

function Now({ brief }: { brief: GoalBrief }) {
  const { now, threads, active, ran, closed } = brief;
  return (
    <AnswerRow label={closed ? "Result" : "Now"}>
      <dd className="flex min-w-0 items-start gap-2">
        {active && (
          <span className="flex h-5 items-center text-info">
            <Spinner size="xs" aria-label="An agent is working" />
          </span>
        )}
        <span className="min-w-0 wrap-anywhere">
          {now && (
            <span className={cn(now.quiet && "text-muted-foreground")}>
              {now.text} <GoalAge at={now.at} />
            </span>
          )}
          <RunningThreads threads={threads} />
          {ran?.failed && (
            <span className="block text-destructive-foreground">
              {ran.title} {ran.label} <GoalAge at={ran.at} />
            </span>
          )}
        </span>
      </dd>
    </AnswerRow>
  );
}

function Quiet({ children, status = false }: { children: ReactNode; status?: boolean }) {
  return (
    <p role={status ? "status" : undefined} className="text-muted-foreground">
      {children}
    </p>
  );
}

/** Answers the user gave to this goal's questions, which no recorded decision repeats. */
function Answers({ phases }: { phases: readonly GoalPhase[] }) {
  const answers = phases.filter(({ answer }) => answer?.question);
  if (answers.length === 0) return null;
  return (
    <ul aria-label="Your answers" className="pb-3">
      {answers.map(({ id, startedAt, answer }) => (
        <li
          key={id}
          className="flex items-baseline justify-between gap-3 border-b border-border py-2"
        >
          <span className="min-w-0 wrap-anywhere">
            {answer!.text}
            <span className="block text-xs text-muted-foreground">{answer!.question}</span>
          </span>
          <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
            You · <GoalAge at={startedAt} />
          </span>
        </li>
      ))}
    </ul>
  );
}

const RESULT_TONE = {
  running: "text-info",
  you: "text-warning",
  good: "text-success",
  bad: "text-destructive",
  quiet: "text-muted-foreground",
} as const;

function Results({ phases }: { phases: readonly GoalPhase[] }) {
  const results = phases.flatMap((phase) =>
    phase.results
      .toReversed()
      .map((result) => ({ ...result, tone: phaseTone({ ...phase, results: [result] }) })),
  );
  if (results.length === 0) return null;
  return (
    <ul aria-label="Results">
      {results.map(({ sequence, at, report, tone }) => (
        <li
          key={`${sequence}:${at}`}
          className="flex items-baseline justify-between gap-3 border-b border-border py-2"
        >
          <span className="min-w-0 wrap-anywhere">
            <span className={cn("me-2 inline-block w-14 text-xs font-semibold", RESULT_TONE[tone])}>
              {PHASE_LABEL[report.kind]}
            </span>
            {reportParts(report.summary).headline}
          </span>
          <GoalAge at={at} />
        </li>
      ))}
    </ul>
  );
}

function EvidenceTab({
  phases,
  brief,
  environmentId,
  children,
}: {
  phases: readonly GoalPhase[];
  brief: GoalBrief;
  environmentId: EnvironmentId;
  children: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const pictures = [
    ...new Map(
      phases
        .flatMap(phaseFiles)
        .filter(isPicture)
        .map((file) => [file.path ?? file.attachmentId, file]),
    ).values(),
  ];
  const shown = all ? pictures : pictures.slice(0, PICTURE_LIMIT);
  const reported = phases.some(({ results }) => results.length > 0);
  return (
    <div className="space-y-4">
      {pictures.length === 0 && !reported && brief.checks.length === 0 && (
        <Quiet>No results recorded. What the agents wrote is under Phases.</Quiet>
      )}
      {pictures.length > 0 && (
        <div className="space-y-2">
          <GoalPictureGallery files={shown} environmentId={environmentId} />
          {pictures.length > PICTURE_LIMIT && (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? "Show fewer" : `Show all ${pictures.length} pictures`}
            </Button>
          )}
        </div>
      )}
      <Results phases={phases} />
      {brief.checks.length > 0 && <GoalChecks brief={brief} />}
      {children}
    </div>
  );
}

const PICTURE_LIMIT = 6;

/** An opened goal: its summary, what happens now, what waits for the user, and its phases. */
export function GoalPage({
  row,
  brief,
  initiative,
  environmentId,
  threads,
  mutation,
  menu,
  confirmation,
  reason,
  everyAsk,
  children,
}: {
  row: InitiativeGoalRow;
  brief: GoalBrief;
  initiative: Group;
  environmentId: EnvironmentId;
  threads: readonly EnvironmentThreadShell[];
  mutation: ReturnType<typeof useGoalMutation>;
  menu: ReactNode;
  confirmation: ReactNode;
  reason: ReactNode;
  everyAsk: boolean;
  children: ReactNode;
}) {
  const { goal, links, unavailable, unreadable } = row;
  const groupId = goal.id;
  const id = useId();
  const [chosen, setChosen] = useState<Tab>("Phases");
  const [showChanges, setShowChanges] = useState(false);
  const tabList = useRef<HTMLDivElement>(null);
  const canRead = useAtomValue(goalPhasesQuery.permissionAtom(environmentId));
  const query = useEnvironmentQuery(
    canRead ? goalPhasesQuery({ environmentId, input: { goalId: groupId } }) : null,
  );
  const phases = query.data?.phases ?? [];
  const flagIndex = useAtomValue(goalFlagIndexAtom);
  const goalThreadIds = row.assignments.map((assignment) => assignment.link.thread.threadId);
  const flags = goalFlags(flagIndex, environmentId, groupId);
  const hasFlags =
    flags.length > 0 ||
    goalCappedFlagThreads(flagIndex, environmentId, groupId, goalThreadIds).length > 0;
  const { summary, next } = goalSummary(goal.notes);
  const counts: Partial<Record<Tab, number>> = {
    Decisions:
      (goal.decisions?.filter(({ withdrawn }) => !withdrawn).length ?? 0) +
      phases.filter(({ answer }) => answer?.question).length,
    Threads: row.assignments.length,
    Documents: (goal.documentLinks?.length ?? 0) + goal.trackerLinks.length,
    Flagged: flags.length,
  };
  const tabs = TABS.filter((name) => name !== "Flagged" || hasFlags);
  // Flagged leaves when its last passage is read, perhaps while it shows.
  const tab = tabs.includes(chosen) ? chosen : "Phases";
  function onTabKey(event: KeyboardEvent<HTMLDivElement>) {
    const at = tabs.indexOf(tab);
    const to =
      event.key === "ArrowRight"
        ? (at + 1) % tabs.length
        : event.key === "ArrowLeft"
          ? (at + tabs.length - 1) % tabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : null;
    if (to === null) return;
    event.preventDefault();
    setChosen(tabs[to]!);
    tabList.current?.querySelectorAll<HTMLElement>("[role=tab]")[to]?.focus();
  }

  const loading = (
    <Quiet status>
      {!canRead
        ? "Reading a goal's phases requires history access."
        : query.error
          ? "Could not load this goal's phases."
          : "Loading phases…"}
      {query.error && (
        <>
          {" "}
          <Button size="xs" variant="ghost" onClick={query.refresh}>
            Retry
          </Button>
        </>
      )}
    </Quiet>
  );
  return (
    <div className="@container/goal min-w-0 text-sm">
      <div className="space-y-3">
        <Summary text={summary} />
        {reason}
        <dl className="m-0 space-y-1.5 [--text-xs:0.8125rem]">
          <Now brief={brief} />
          {(!brief.closed || brief.asks.length > 0) && (
            <GoalYou
              {...{ row, brief, environmentId, everyAsk }}
              onlyWaiting
              flagged={flags.filter(({ flag }) => flag.state === "open").length}
              onOpenMore={() => setChosen("Flagged")}
              onClearMark={
                mutation.allowed && !mutation.pending
                  ? () => void mutation.change({ type: "group.set-status", groupId, status: null })
                  : undefined
              }
            />
          )}
        </dl>
      </div>
      <div className="mt-3.5 flex items-center gap-1 border-b border-border">
        <div
          ref={tabList}
          role="tablist"
          aria-label={`About ${goal.name}`}
          className="-ms-2.5 flex min-w-0 flex-1 gap-0.5 overflow-x-auto [scrollbar-width:none]"
          onKeyDown={onTabKey}
        >
          {tabs.map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              id={`${id}-${name}`}
              aria-selected={name === tab}
              aria-controls={`${id}-panel`}
              tabIndex={name === tab ? 0 : -1}
              className={cn(
                "-mb-px shrink-0 cursor-pointer border-b-2 px-2.5 py-1.5 whitespace-nowrap outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                name === tab
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground",
              )}
              onClick={() => setChosen(name)}
            >
              {name}
              {counts[name] ? (
                <span className="ms-1 text-xs tabular-nums text-muted-foreground">
                  {counts[name]}
                </span>
              ) : null}
            </button>
          ))}
        </div>
        {menu}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} className="pt-3.5">
        {tab === "Phases" && (
          <>
            {query.data === null ? (
              loading
            ) : phases.length === 0 && !next ? (
              <Quiet>No work yet. Phases appear here once an agent works on this goal.</Quiet>
            ) : (
              <GoalPhaseList {...{ phases, next, environmentId }} />
            )}
            {query.data?.more && <Quiet>Older work is left out here.</Quiet>}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
              <Button
                size="xs"
                variant="ghost-muted"
                aria-expanded={showChanges}
                onClick={() => setShowChanges(!showChanges)}
              >
                Every change
              </Button>
              {confirmation}
            </div>
            {showChanges && (
              <section aria-label="Every change" className="space-y-3 pt-2 text-xs">
                <GoalTimeline {...{ row, environmentId }} initiativeId={initiative.id} />
                <GoalHistory
                  environmentId={environmentId}
                  initiativeId={initiative.id}
                  goalId={groupId}
                  threads={threads}
                />
              </section>
            )}
          </>
        )}
        {tab === "Decisions" && (
          <>
            <Answers phases={phases} />
            <GoalDecisions {...{ goal, environmentId, threads }} />
          </>
        )}
        {tab === "Evidence" && (
          <EvidenceTab {...{ phases, brief, environmentId }}>
            <GoalCompletion
              environmentId={environmentId}
              initiativeId={initiative.id}
              {...{ goal, threads }}
            />
          </EvidenceTab>
        )}
        {tab === "Threads" && (
          <div className="space-y-2">
            {row.assignments.length === 0 && <Quiet>No threads yet.</Quiet>}
            <GoalAssignments
              assignments={row.assignments}
              threads={threads}
              onUnlink={
                mutation.allowed
                  ? {
                      pending: mutation.pending,
                      unlink: (threadId) =>
                        void mutation.change({ type: "membership.remove", groupId, threadId }),
                    }
                  : null
              }
            />
            <GoalDoubtList {...{ environmentId, unreadable, unavailable, links }} />
          </div>
        )}
        {tab === "Documents" && (
          <div className="space-y-3">
            {goal.trackerLinks.length > 0 && (
              <ul aria-label="Tracker links">
                {goal.trackerLinks.map((link) => (
                  <li key={link.id} className="border-b border-border py-2">
                    <TrackerLink link={link} />
                  </li>
                ))}
              </ul>
            )}
            <GroupDocuments environmentId={environmentId} group={goal} />
          </div>
        )}
        {tab === "Flagged" && <GoalFlagList {...{ environmentId, groupId, goalThreadIds }} />}
      </div>
      {children}
    </div>
  );
}
