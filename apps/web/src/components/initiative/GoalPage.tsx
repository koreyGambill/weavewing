import { useAtomValue } from "@effect/atom-react";
import { goalNoteLead, goalProofLabel, type GoalBrief } from "@weave/client-runtime/goal-brief";
import { goalReason, type InitiativeGoalRow } from "@weave/client-runtime/goals";
import { goalCappedFlagThreads, goalFlags } from "@weave/client-runtime/state/thread-flags";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { GOAL_PHASE_PAGE, type EnvironmentId, type GoalPhase, type Group } from "@weave/contracts";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { GoalFlagList } from "../flags/GoalFlagList";
import { goalFlagIndexAtom } from "../flags/threadFlags-web-state";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { WorkStatusMark, workStatusTextClass } from "../WorkStatusMark";
import { AnswerRow, GoalAge, GoalChecks, GoalYou, RunningThreads } from "./GoalAnswers";
import { GoalAssignments } from "./GoalAssignments";
import { GoalCompletion } from "./GoalCompletion";
import { GoalDecisions } from "./GoalDecisions";
import { GoalHistory } from "./GoalHistory";
import { GoalTimeline } from "./GoalMore";
import { GoalPhaseList, PhaseDocument, ResultSource } from "./GoalPhaseList";
import {
  goalSummary,
  isPicture,
  largerRead,
  PHASE_LABEL,
  phaseDocuments,
  phaseFiles,
  phaseLabel,
  phaseTone,
  pushedOutPhases,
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
const STATUS_CHARS = 320;

function Status({ text, at }: { text: string; at: string | null }) {
  const [whole, setWhole] = useState(false);
  const long = text.length > STATUS_CHARS;
  const lead = goalNoteLead(text);
  return (
    <p className="max-w-[80ch] whitespace-pre-wrap wrap-anywhere select-text">
      <span>{long && !whole ? lead : text}</span> <GoalAge at={at} />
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

function Now({
  brief,
  status,
  statusAt,
  reason,
}: {
  brief: GoalBrief;
  /** The goal's notes, which say where it stands. */
  status: string;
  statusAt: string | null;
  reason: ReactNode;
}) {
  const { now, threads, active, ran, closed, asks } = brief;
  const stopped = closed ? undefined : asks.find(({ kind }) => kind !== "question");
  return (
    <AnswerRow label={closed ? "Result" : "Now"}>
      <dd className="min-w-0 space-y-0.5 wrap-anywhere">
        {status !== "" && <Status text={status} at={statusAt} />}
        {stopped && (
          <p className={cn("flex items-start gap-2", workStatusTextClass("needs you"))}>
            <span className="flex h-5 items-center">
              <WorkStatusMark status="needs you" decorative />
            </span>
            {stopped.text}
          </p>
        )}
        {reason ??
          (now && !stopped && (
            <p className={cn(now.quiet && "text-muted-foreground")}>
              {now.text} <GoalAge at={now.at} />
            </p>
          ))}
        {threads.length > 0 && (
          <div className="flex min-w-0 items-start gap-2">
            {active && (
              <span className="flex h-5 items-center text-info">
                <Spinner size="xs" aria-label="An agent is working" />
              </span>
            )}
            <RunningThreads threads={threads} />
          </div>
        )}
        {ran?.failed && (
          <p className="text-destructive-foreground">
            {ran.title} {ran.label} <GoalAge at={ran.at} />
          </p>
        )}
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

/** Answers to this goal's questions, each with who gave it: the user, or an agent about the user. */
function Answers({ phases }: { phases: readonly GoalPhase[] }) {
  const answers = phases.filter(({ answer }) => answer?.question);
  if (answers.length === 0) return null;
  return (
    <ul aria-label="Answers" className="pb-3">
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
            {answer!.reportedByAgent ? "Reported by an agent" : "You"} · <GoalAge at={startedAt} />
          </span>
        </li>
      ))}
    </ul>
  );
}

const RESULT_TONE = {
  running: "text-info",
  waiting: "text-warning",
  you: "text-warning",
  good: "text-success",
  bad: "text-destructive",
  quiet: "text-muted-foreground",
} as const;

function Results({ phases }: { phases: readonly GoalPhase[] }) {
  const results = phases.flatMap((phase) =>
    phase.results.toReversed().map((result) => ({
      result,
      contributors: phase.contributors,
      tone: phaseTone({
        ...phase,
        kind: result.report.kind,
        contributors: [],
        results: [result],
        findings: phase.findings.filter(({ number }) =>
          result.report.findings?.some((finding) => finding.number === number),
        ),
      }),
    })),
  );
  if (results.length === 0) return null;
  return (
    <ul aria-label="Results">
      {results.map(({ result, contributors, tone }) => (
        <li
          key={`${result.sequence}:${result.at}`}
          className="flex items-baseline justify-between gap-3 border-b border-border py-2"
        >
          <span className="min-w-0 wrap-anywhere">
            <span
              className={cn("me-2 inline-block min-w-14 text-xs font-semibold", RESULT_TONE[tone])}
            >
              {result.report.name ?? PHASE_LABEL[result.report.kind]}
            </span>
            {reportParts(result.report.summary).headline}
            <ResultSource {...{ result, contributors }} />
          </span>
          <GoalAge at={result.at} />
        </li>
      ))}
    </ul>
  );
}

function EvidenceTab({
  goal,
  unread,
  earlier,
  phases,
  brief,
  environmentId,
  children,
}: {
  goal: Group;
  /** What stands in for phases that could not be read; null once they are. */
  unread: ReactNode;
  earlier: ReactNode;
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
      {unread}
      {!unread && pictures.length === 0 && !reported && brief.checks.length === 0 && (
        <Quiet>No results recorded in these phases. What the agents wrote is under Phases.</Quiet>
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
      {earlier}
      {(brief.checks.length > 0 || brief.parts.total > 0) && (
        <div>
          <p className="pb-1 text-muted-foreground">{goalProofLabel(brief, goal)}</p>
          {brief.checks.length > 0 && <GoalChecks brief={brief} />}
        </div>
      )}
      {children}
    </div>
  );
}

const PICTURE_LIMIT = 6;
/** How many earlier phases one press adds. */
const EARLIER_STEP = 40;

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
  const [limit, setLimit] = useState(GOAL_PHASE_PAGE);
  const query = useEnvironmentQuery(
    canRead ? goalPhasesQuery({ environmentId, input: { goalId: groupId, limit } }) : null,
  );
  // A larger read keeps the phases at hand in place, and so does one that new phases ask for:
  // the ones they would push out may be open.
  const [kept, setKept] = useState({ page: query.data, limit });
  if (query.data !== null && query.data !== kept.page) {
    const pushedOut =
      kept.limit === limit && kept.page !== null ? pushedOutPhases(query.data, kept.page) : 0;
    const larger = pushedOut > 0 ? largerRead(limit, pushedOut) : null;
    if (larger === null) setKept({ page: query.data, limit });
    else setLimit(larger);
  }
  const page = kept.page;
  const phases = page?.phases ?? [];
  const flagIndex = useAtomValue(goalFlagIndexAtom);
  const goalThreadIds = row.assignments.map((assignment) => assignment.link.thread.threadId);
  const flags = goalFlags(flagIndex, environmentId, groupId);
  const hasFlags =
    flags.length > 0 ||
    goalCappedFlagThreads(flagIndex, environmentId, groupId, goalThreadIds).length > 0;
  // Where the phases cannot be read, nothing else shows what comes next, so Now keeps all of it.
  const noPhases = !canRead || (query.error !== null && page === null);
  const { summary, next } = noPhases
    ? { summary: goal.notes.trim(), next: null }
    : goalSummary(goal.notes);
  const documents = phaseDocuments(phases);
  const counts: Partial<Record<Tab, number>> = {
    Decisions:
      (goal.decisions?.filter(({ withdrawn }) => !withdrawn).length ?? 0) +
      phases.filter(({ answer }) => answer?.question).length,
    Threads: row.assignments.length,
    Documents: (goal.documentLinks?.length ?? 0) + goal.trackerLinks.length + documents.length,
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
          ? "Phases and evidence are not available from this server. It may run an older Weavewing."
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
  // What the tabs list comes from the phases at hand, so each says when there is more to read.
  const larger = largerRead(limit, EARLIER_STEP);
  const earlier = page !== null && page.earlier > 0 && larger !== null && (
    <div className="-ms-2 pt-1">
      <Button
        size="xs"
        variant="ghost-muted"
        disabled={query.data === null}
        onClick={() => setLimit(larger)}
      >
        {tab === "Phases"
          ? `${page.earlier} earlier ${page.earlier === 1 ? "phase" : "phases"}`
          : `Look in ${page.earlier} earlier ${page.earlier === 1 ? "phase" : "phases"} too`}
      </Button>
    </div>
  );
  return (
    <div className="@container/goal min-w-0 text-sm">
      <div className="space-y-3">
        {goal.purpose && (
          <p className="max-w-[62ch] whitespace-pre-wrap wrap-anywhere select-text">
            {goal.purpose}
          </p>
        )}
        <dl className="m-0 space-y-1.5 [--text-xs:0.8125rem]">
          <Now
            brief={brief}
            status={summary}
            statusAt={goal.notesEditedAt}
            reason={goalReason(goal) ? reason : null}
          />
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
      <div
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${tab}`}
        className="pt-3.5"
        // The panel around a goal closes on Escape, which must not throw away what was typed.
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          const { target, currentTarget } = event;
          if (!(target instanceof HTMLElement) || !currentTarget.contains(target)) return;
          if (!target.matches("input, textarea, [contenteditable]")) return;
          event.preventDefault();
          tabList.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
        }}
      >
        {tab === "Phases" && (
          <>
            {page === null ? (
              loading
            ) : phases.length === 0 && !next ? (
              <Quiet>No work yet. Phases appear here once an agent works on this goal.</Quiet>
            ) : (
              <GoalPhaseList
                {...{ phases, next, environmentId }}
                goalDone={goal.status === "done"}
              />
            )}
            {earlier}
            {page !== null && !earlier && (page.more || page.earlier > 0) && (
              <Quiet>Older work is left out here.</Quiet>
            )}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
              <div className="-ms-2">
                <Button
                  size="xs"
                  variant="ghost-muted"
                  aria-expanded={showChanges}
                  onClick={() => setShowChanges(!showChanges)}
                >
                  Every change
                </Button>
              </div>
              {confirmation}
            </div>
            {showChanges && (
              <div className="space-y-3 pt-2 text-xs">
                <GoalTimeline {...{ row, environmentId }} initiativeId={initiative.id} />
                <section aria-label="Every change">
                  <GoalHistory
                    environmentId={environmentId}
                    initiativeId={initiative.id}
                    goalId={groupId}
                    threads={threads}
                  />
                </section>
              </div>
            )}
          </>
        )}
        {tab === "Decisions" && (
          <>
            <Answers phases={phases} />
            {earlier}
            <GoalDecisions {...{ goal, environmentId, threads }} />
          </>
        )}
        {tab === "Evidence" && (
          <EvidenceTab
            {...{ goal, phases, brief, environmentId, earlier }}
            unread={page ? null : loading}
          >
            <div className="-ms-2 empty:hidden [&_section]:ps-2">
              <GoalCompletion
                environmentId={environmentId}
                initiativeId={initiative.id}
                {...{ goal, threads }}
              />
            </div>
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
            {documents.length > 0 && (
              <ul aria-label="From phases">
                {documents.map(({ file, phase }) => (
                  <li
                    key={file.path ?? file.artifactId ?? file.name}
                    className="flex items-baseline justify-between gap-3 border-b border-border py-2"
                  >
                    <span className="min-w-0 wrap-anywhere">
                      <PhaseDocument file={file} />
                    </span>
                    <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
                      {phaseLabel(phase)} · <GoalAge at={phase.endedAt ?? phase.startedAt} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {earlier}
            <GroupDocuments environmentId={environmentId} group={goal} />
          </div>
        )}
        {tab === "Flagged" && <GoalFlagList {...{ environmentId, groupId, goalThreadIds }} />}
      </div>
      {children}
    </div>
  );
}
