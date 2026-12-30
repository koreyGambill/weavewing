import type {
  EnvironmentId,
  GoalEarlierFinding,
  GoalPhase,
  GoalPhaseKind,
  GoalPlannedPhase,
  ScopedThreadRef,
  GroupId,
} from "@weave/contracts";
import { DECISION_WITHOUT_WORDS } from "@weave/client-runtime/goals";
import { formatModelSlugName } from "@weave/shared/model";
import {
  CheckIcon,
  FrameIcon,
  GitCommitHorizontalIcon,
  HammerIcon,
  MinusIcon,
  MonitorDownIcon,
  PencilIcon,
  RocketIcon,
  SearchIcon,
  TelescopeIcon,
  UserIcon,
  type LucideIcon,
} from "lucide-react";
import { useId, useRef, useState, type ReactNode, useEffect, useEffectEvent } from "react";
import { flushSync } from "react-dom";
import { cn } from "../../lib/utils";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentProviders } from "../../state/environments";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import {
  formatDayAwareTimestamp,
  formatFullTimestamp,
  formatShortTimestamp,
} from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { RelativeTime } from "../RelativeTime";
import { ThreadGlyph } from "../ThreadGlyph";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { ThreadSymbol } from "../ThreadTitle";
import { WorkStatusMark } from "../WorkStatusMark";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { GoalPictureGallery } from "./GoalPictureGallery";
import {
  contributorName,
  contributorOutcome,
  fileLink,
  findingMark,
  findingsLabel,
  isPicture,
  phaseDetails,
  phaseFiles,
  phaseHeadline,
  phaseLabel,
  phaseTone,
  phaseVerdict,
  phaseWorkedMs,
  unfixedWords,
  workedLabel,
  phaseOfReport,
  type PhaseFile,
  type PhaseTone,
} from "./goalPhases.logic";
import { DecisionBasis } from "./GoalDecisions";
import { goalLinkClass } from "./goalLink";
import { MessageRevealLink } from "./RecordingTurnLink";
import { useDecisionBasis } from "./state";

const ICON: Record<GoalPhaseKind, LucideIcon> = {
  implementation: PencilIcon,
  review: SearchIcon,
  test: SearchIcon,
  design: FrameIcon,
  research: TelescopeIcon,
  landing: GitCommitHorizontalIcon,
  release: RocketIcon,
  install: MonitorDownIcon,
  other: HammerIcon,
  you: UserIcon,
};

const TONE: Record<PhaseTone, { node: string; text: string }> = {
  running: { node: "bg-info/15 text-info", text: "text-info" },
  waiting: { node: "bg-warning/15 text-warning", text: "text-warning" },
  you: { node: "bg-warning/15 text-warning", text: "text-warning" },
  good: { node: "bg-success/15 text-success", text: "text-success" },
  bad: { node: "bg-destructive/15 text-destructive", text: "text-destructive" },
  quiet: { node: "bg-muted text-muted-foreground", text: "text-muted-foreground" },
};

type Contributor = GoalPhase["contributors"][number];

/** A model's name as its provider gives it. */
function useModelName(environmentId: EnvironmentId) {
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  return (slug: string | null) =>
    slug === null
      ? "An agent"
      : (providers
          .flatMap(({ models }) => models)
          .find((model) => model.slug === slug || model.aliases?.includes(slug))
          ?.name.replace(/^Claude /, "") ?? formatModelSlugName(slug));
}

/** A contributing thread's own symbol, which opens that thread. */
function ContributorGlyph({ contributor }: { contributor: Contributor }) {
  const { thread, glyphSeed, subagent, title } = contributor;
  const name = contributorName(contributor);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ThreadOpenLink
            aria-label={name}
            thread={thread}
            hint={{ subagent, title }}
            className="relative z-1 grid size-6 shrink-0 place-items-center rounded-md outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
      >
        <ThreadGlyph
          threadId={thread.threadId}
          seed={glyphSeed ?? undefined}
          className="size-4.5"
          decorative
          tight
        />
      </TooltipTrigger>
      <TooltipPopup className="max-w-80 break-words">{name}</TooltipPopup>
    </Tooltip>
  );
}

const GLYPH_LIMIT = 3;

function ContributorGlyphs({ contributors }: { contributors: readonly Contributor[] }) {
  const rest = contributors.slice(GLYPH_LIMIT);
  const names = rest.map(contributorName);
  return (
    <span className="flex shrink-0 items-center empty:hidden">
      {contributors.slice(0, GLYPH_LIMIT).map((contributor, index) => (
        <span
          key={contributor.thread.threadId}
          className={index > 0 ? "hidden @min-[33rem]/goal:inline" : undefined}
        >
          <ContributorGlyph contributor={contributor} />
        </span>
      ))}
      {rest.length > 0 && (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                role="img"
                aria-label={names.join(", ")}
                className="relative z-1 hidden ps-0.5 text-xs tabular-nums text-muted-foreground @min-[33rem]/goal:inline"
              />
            }
          >
            +{rest.length}
          </TooltipTrigger>
          <TooltipPopup className="max-w-80 break-words whitespace-pre-line">
            {names.join("\n")}
          </TooltipPopup>
        </Tooltip>
      )}
    </span>
  );
}

function PhaseTime({ phase }: { phase: GoalPhase }) {
  const format = useClientSettings(({ timestampFormat }) => timestampFormat);
  const { startedAt, endedAt } = phase;
  const worked = phaseWorkedMs(phase);
  const text =
    endedAt === null
      ? `since ${formatShortTimestamp(startedAt, format)}`
      : worked === 0
        ? formatDayAwareTimestamp(startedAt, format)
        : workedLabel(worked);
  const started = formatFullTimestamp(startedAt, format);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground" />
        }
      >
        {text}
      </TooltipTrigger>
      <TooltipPopup>
        {endedAt === null || worked === 0
          ? started
          : `${started} to ${formatFullTimestamp(endedAt, format)}`}
      </TooltipPopup>
    </Tooltip>
  );
}

const FINDING_LIMIT = 5;
const FINDING_MARK = {
  not_fixed: { icon: null, look: "border-destructive", bar: "bg-destructive" },
  fixed: { icon: CheckIcon, look: "border-success text-success", bar: "bg-success" },
  claimed: {
    icon: CheckIcon,
    look: "border-muted-foreground text-muted-foreground",
    bar: "bg-muted-foreground",
  },
  left_out: { icon: MinusIcon, look: "border-border text-muted-foreground", bar: "bg-border" },
} as const;
const FINDING_ORDER = ["not_fixed", "claimed", "fixed", "left_out"] as const;

type Finding = GoalPhase["findings"][number];

const byMark = <T extends Finding>(findings: readonly T[]) =>
  FINDING_ORDER.flatMap((mark) => findings.filter((finding) => findingMark(finding) === mark));

/** A phase named inside a finding's words, which opens it; "a later phase" while it is not loaded. */
function PhaseLink({
  id,
  phases,
  onPhase,
}: { id: string } & Pick<PhaseContext, "phases" | "onPhase">) {
  const phase = phases.find((candidate) => candidate.id === id);
  if (!phase) return "another phase";
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <button type="button" className={goalLinkClass} onClick={() => onPhase(phase.id)} />
          }
        >
          {phaseLabel(phase)}
        </TooltipTrigger>
        <TooltipPopup className="max-w-80 break-words">{phaseHeadline(phase).text}</TooltipPopup>
      </Tooltip>
      {", "}
      <RelativeTime timestamp={phase.endedAt ?? phase.startedAt} />
    </>
  );
}

/** Who gave a finding of this phase its state since, and whether a reviewer agreed. */
function FindingSince({
  finding: { state, settledBy, checkedBy },
  link,
}: {
  finding: Finding;
  link: (id: string) => ReactNode;
}) {
  if (state === "left_out") return "Left out on purpose";
  if (settledBy === null) return null;
  if (state === "not_fixed") return <>Not fixed after all in {link(settledBy)}</>;
  if (checkedBy === settledBy) return <>Found fixed in {link(settledBy)}</>;
  return (
    <>
      Fixed in {link(settledBy)}
      {checkedBy !== undefined && <> · checked again in {link(checkedBy)}</>}
    </>
  );
}

/** How a finding from an earlier review stood here. Only a reviewer's own word is a check. */
function FindingMet({
  finding: { state, settledBy, checkedBy, later, said },
  phaseId,
  goalDone,
  link,
}: {
  finding: GoalEarlierFinding;
  phaseId: string;
  goalDone: boolean;
  link: (id: string) => ReactNode;
}) {
  if (state === "left_out") return "Left out on purpose";
  if (later && settledBy !== null)
    return state === "fixed" ? (
      <>
        Fixed since, in {link(settledBy)}
        {checkedBy !== undefined && checkedBy !== settledBy && (
          <> · checked again in {link(checkedBy)}</>
        )}
      </>
    ) : (
      <>Not fixed after all in {link(settledBy)}</>
    );
  if (state === "not_fixed") {
    if (said !== "not_fixed") return unfixedWords(goalDone);
    return settledBy === phaseId ? "Not fixed after all" : "Still not fixed";
  }
  if (said === "fixed")
    return settledBy === phaseId ? "Found fixed here" : "Fixed · checked again here";
  if (checkedBy !== undefined) return <>Fixed · checked again in {link(checkedBy)}</>;
  return "Fixed · not checked again";
}

function FindingRows<T extends Finding>({
  label,
  findings,
  hidden = 0,
  goalDone,
  renderWords,
}: {
  label: string;
  findings: readonly T[];
  /** Findings the server left out of the list. */
  hidden?: number;
  goalDone: boolean;
  renderWords: (finding: T) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const names = {
    not_fixed: unfixedWords(goalDone),
    claimed: "Fixed, as the agent that worked on it says",
    fixed: "Fixed",
    left_out: "Left out on purpose",
  };
  return (
    <>
      <ul aria-label={label}>
        {(all ? findings : findings.slice(0, FINDING_LIMIT)).map((finding) => {
          const { number, text, state, reason } = finding;
          const mark = findingMark(finding);
          const { icon: Icon, look } = FINDING_MARK[mark];
          const said = renderWords(finding);
          return (
            <li
              key={number}
              className={cn(
                "flex items-start gap-2.25 py-0.75",
                state === "left_out" && "text-muted-foreground",
              )}
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span
                      role="img"
                      aria-label={names[mark]}
                      className={cn(
                        "mt-0.75 grid size-3.75 shrink-0 place-items-center rounded-full border",
                        state === "not_fixed" && goalDone ? "border-muted-foreground" : look,
                      )}
                    />
                  }
                >
                  {Icon && <Icon className="size-2.5" strokeWidth={3} />}
                </TooltipTrigger>
                <TooltipPopup>{names[mark]}</TooltipPopup>
              </Tooltip>
              <span className="min-w-0 flex-1 wrap-anywhere">
                {text}
                {(said || reason) && (
                  <span className="block text-xs text-muted-foreground">
                    {said}
                    {said && reason && ": "}
                    {reason}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {findings.length > FINDING_LIMIT && (
        <div className="-ms-2">
          <Button size="xs" variant="ghost-muted" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${findings.length}`}
          </Button>
        </div>
      )}
      {hidden > 0 && <p className="text-xs text-muted-foreground">And {hidden} more</p>}
    </>
  );
}

/**
 * What a review or test found, and how it met what earlier ones had. The lists are the record of
 * their moment; the marks are of today.
 */
function Findings({
  phase,
  phases,
  goalDone,
  onPhase,
}: Pick<PhaseContext, "phases" | "goalDone" | "onPhase"> & { phase: GoalPhase }) {
  const { findings, fromEarlier } = phase;
  const link = (id: string) => <PhaseLink {...{ id, phases, onPhase }} />;
  const met = fromEarlier?.findings ?? [];
  if (findings.length === 0 && met.length === 0) return null;
  const own = (
    <FindingRows
      label="Findings"
      findings={byMark(findings)}
      goalDone={goalDone}
      renderWords={(finding) => {
        if (finding.state !== "not_fixed" || finding.settledBy !== null)
          return <FindingSince finding={finding} link={link} />;
        return met.length > 0 ? unfixedWords(goalDone) : null;
      }}
    />
  );
  const box = "rounded-lg border border-border bg-accent/40 px-3.5 py-3";
  if (met.length === 0) {
    const count = (mark: (typeof FINDING_ORDER)[number]) =>
      findings.filter((finding) => findingMark(finding) === mark).length;
    return (
      <div className={box}>
        <p className="font-semibold">{findingsLabel(findings, goalDone)}</p>
        <div aria-hidden className="my-2.5 flex h-1.5 gap-0.75">
          {FINDING_ORDER.map(
            (state) =>
              count(state) > 0 && (
                <span
                  key={state}
                  className={cn(
                    "rounded-full",
                    state === "not_fixed" && goalDone
                      ? "bg-muted-foreground"
                      : FINDING_MARK[state].bar,
                  )}
                  style={{ flexGrow: count(state) }}
                />
              ),
          )}
        </div>
        {own}
      </div>
    );
  }
  const heading = "pb-0.5 text-xs font-semibold";
  const listed = met.filter(({ state }) => state !== "left_out").length;
  return (
    <div className={cn(box, "space-y-3")}>
      <div>
        <p className={heading}>{findings.length === 0 ? "Nothing new" : "New"}</p>
        {findings.length > 0 && own}
      </div>
      <div>
        <p className={heading}>From earlier reviews</p>
        <FindingRows
          label="From earlier reviews"
          findings={byMark(met)}
          hidden={fromEarlier!.fixed + fromEarlier!.fixedSince + fromEarlier!.notFixed - listed}
          goalDone={goalDone}
          renderWords={(finding) => (
            <FindingMet {...{ finding, goalDone, link }} phaseId={phase.id} />
          )}
        />
      </div>
    </div>
  );
}

/** A contributing thread by its symbol and name, which open it. */
export function ContributorLink({
  contributor: { thread, glyphSeed, subagent, title },
  quiet = false,
}: {
  contributor: Pick<Contributor, "thread" | "glyphSeed" | "subagent" | "title">;
  quiet?: boolean;
}) {
  return (
    <ThreadOpenLink
      thread={thread}
      hint={{ subagent, title }}
      className={cn(
        "relative z-1 inline-flex min-w-0 max-w-full items-baseline gap-1.75 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        quiet
          ? "text-xs text-muted-foreground hover:text-foreground hover:underline"
          : "underline decoration-border underline-offset-3 hover:decoration-foreground",
      )}
    >
      <ThreadGlyph
        threadId={thread.threadId}
        seed={glyphSeed ?? undefined}
        className={cn("shrink-0 self-start", quiet ? "size-4" : "mt-0.25 size-4.5")}
        decorative
        tight
      />
      <span className={cn("min-w-0", quiet ? "truncate" : "wrap-anywhere")}>{title}</span>
    </ThreadOpenLink>
  );
}

/** Who reported something outside any turn that the page knows. */
export function ReporterName({ thread }: { thread: ScopedThreadRef | null }) {
  if (thread === null) return <span className="text-xs text-muted-foreground">You</span>;
  return (
    <ThreadOpenLink
      thread={thread}
      className="relative z-1 inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground hover:underline"
    >
      <ThreadSymbol thread={thread} className="size-4" />A thread
    </ThreadOpenLink>
  );
}

const OUTCOME_TONE = {
  good: "text-success",
  bad: "text-destructive",
  quiet: "text-muted-foreground",
} as const;

function ContributorRow({
  phase,
  contributor,
  model,
  children,
}: {
  phase: GoalPhase;
  contributor: Contributor;
  model: string | null;
  children: ReactNode;
}) {
  const { state, workedMs, turns } = contributor;
  const outcome = contributorOutcome(phase, contributor);
  return (
    <li className="py-1">
      <div className="flex items-baseline gap-x-3">
        <span className="flex min-w-0 flex-1 flex-col items-start gap-x-2 @min-[33rem]/goal:flex-row @min-[33rem]/goal:flex-wrap @min-[33rem]/goal:items-baseline">
          <ContributorLink contributor={contributor} />
          {model && (
            <span className="ps-6.25 text-xs text-muted-foreground @min-[33rem]/goal:ps-0">
              {model}
            </span>
          )}
        </span>
        <span className="ms-auto flex shrink-0 items-baseline gap-3 text-xs">
          {outcome && (
            <span className={state === "waiting" ? "text-warning" : OUTCOME_TONE[outcome.tone]}>
              {outcome.text}
            </span>
          )}
          {workedMs > 0 && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="min-w-12 text-end whitespace-nowrap tabular-nums text-muted-foreground" />
                }
              >
                {workedLabel(workedMs)}
              </TooltipTrigger>
              <TooltipPopup>{turns === 1 ? "In one turn" : `In ${turns} turns`}</TooltipPopup>
            </Tooltip>
          )}
        </span>
      </div>
      {children}
    </li>
  );
}

/** The start of what an agent wrote last, for a phase it reported no result for. */
function ReportStart({ contributor }: { contributor: Contributor }) {
  const { report, thread } = contributor;
  if (!report) return null;
  return (
    <div className="ms-6.25 mt-1.5 rounded-lg border border-border bg-accent/40 px-3.5 py-3">
      <ChatMarkdown text={report.text} cwd={undefined} threadRef={thread} />
      {report.partial && (
        <p className="pt-1.5 text-xs">
          <ThreadOpenLink className={goalLinkClass} thread={thread}>
            Read the whole report
          </ThreadOpenLink>
        </p>
      )}
    </div>
  );
}

/** One document a phase named, opened the way chat opens a file or an artifact. */
export function PhaseDocument({ file }: { file: PhaseFile }) {
  const { name, path, artifactId, thread } = file;
  if (artifactId !== undefined)
    return (
      <button
        type="button"
        className={goalLinkClass}
        onClick={() =>
          useThreadContextSidebarStore.getState().show("links", {
            section: "links:artifacts",
            thread,
            artifactId,
          })
        }
      >
        {name}
      </button>
    );
  if (path === undefined) return name;
  return <ChatMarkdown inline text={fileLink(path)} cwd={undefined} threadRef={thread} />;
}

const isAtWork = (state: Contributor["state"]) => state === "running" || state === "waiting";

/** The user's message behind a decision that an agent recorded, beside that record. */
function DecisionPhase({
  goal,
  answer,
  decision,
}: {
  goal: { environmentId: EnvironmentId; goalId: GroupId };
  answer: NonNullable<GoalPhase["answer"]>;
  decision: NonNullable<NonNullable<GoalPhase["answer"]>["decision"]>;
}) {
  const basis = useDecisionBasis(goal, decision);
  return (
    <div className="max-w-[62ch] space-y-2 wrap-anywhere">
      {basis ? <DecisionBasis basis={basis} /> : <p role="status">Loading your message…</p>}
      <div>
        <p className="text-xs text-muted-foreground">An agent recorded this as</p>
        <p className="whitespace-pre-line">{answer.text}</p>
      </div>
    </div>
  );
}

interface PhaseContext {
  /** Every phase, for the ones a finding names. */
  phases: readonly GoalPhase[];
  goalDone: boolean;
  environmentId: EnvironmentId;
  goalId: GroupId;
  onPhase: (id: string) => void;
}

function PhaseBody({
  phase,
  phases,
  goalDone,
  environmentId,
  goalId,
  onPhase,
}: PhaseContext & { phase: GoalPhase }) {
  const modelName = useModelName(environmentId);
  const { answer, contributors, results } = phase;
  if (answer?.decision?.source === "yours")
    return (
      <DecisionPhase goal={{ environmentId, goalId }} answer={answer} decision={answer.decision} />
    );
  if (answer)
    return (
      <div className="space-y-2">
        {answer.question && (
          <p className="max-w-[62ch] text-muted-foreground wrap-anywhere">{answer.question}</p>
        )}
        {answer.reportedByAgent ? (
          <div className="max-w-[62ch] wrap-anywhere">
            <p className="text-xs text-muted-foreground">Reported by an agent</p>
            <p className="whitespace-pre-line">{answer.text}</p>
            {answer.decision && <p>{DECISION_WITHOUT_WORDS[answer.decision.source]}</p>}
          </div>
        ) : (
          <blockquote className="max-w-[62ch] border-s-3 border-warning ps-3 whitespace-pre-line wrap-anywhere">
            {answer.text}
          </blockquote>
        )}
        {answer.thread && (
          <p className="text-xs">
            {answer.messageId ? (
              <span className={goalLinkClass}>
                <MessageRevealLink
                  thread={answer.thread}
                  messageId={answer.messageId}
                  tooltip="Shows the message in its thread"
                >
                  Go to the message
                </MessageRevealLink>
              </span>
            ) : (
              <ThreadOpenLink className={goalLinkClass} thread={answer.thread}>
                Open thread
              </ThreadOpenLink>
            )}
          </p>
        )}
      </div>
    );
  const files = phaseFiles(phase);
  const details = phaseDetails(phase);
  const saidBy = ({ thread }: Contributor) =>
    details.filter(({ result }) => result.thread?.threadId === thread.threadId);
  const known = new Set(contributors.flatMap(saidBy));
  const changes = results.filter(({ report }) => report.revision || report.url);
  const documents = files.filter((file) => !isPicture(file));
  const words = ({ result, text }: (typeof details)[number]) =>
    text && (
      <p
        key={`${result.sequence}:${result.at}`}
        className="max-w-[62ch] ps-6.25 pt-0.5 whitespace-pre-line wrap-anywhere"
      >
        {text}
      </p>
    );
  return (
    <div className="space-y-2.5">
      {(contributors.length > 0 || details.length > 0) && (
        <ul aria-label="Who contributed">
          {contributors.map((contributor) => {
            const own = saidBy(contributor);
            return (
              <ContributorRow
                key={contributor.thread.threadId}
                phase={phase}
                contributor={contributor}
                model={contributor.model === null ? null : modelName(contributor.model)}
              >
                {own.map(words)}
                {own.length === 0 && !isAtWork(contributor.state) && (
                  <ReportStart contributor={contributor} />
                )}
              </ContributorRow>
            );
          })}
          {details.map(
            (detail) =>
              !known.has(detail) && (
                <li key={`${detail.result.sequence}:${detail.result.at}`} className="py-1">
                  <ReporterName thread={detail.result.thread} />
                  {words(detail)}
                </li>
              ),
          )}
        </ul>
      )}
      <Findings {...{ phase, phases, goalDone, onPhase }} />
      <GoalPictureGallery files={files.filter(isPicture)} environmentId={environmentId} />
      {(changes.length > 0 || documents.length > 0) && (
        <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-xs">
          {changes.map(({ sequence, at, report: { revision, url } }) => {
            const label = revision
              ? `Change ${/^[a-f0-9]{8,64}$/i.test(revision) ? revision.slice(0, 7) : revision}`
              : "See the source";
            return url ? (
              <a
                key={`${sequence}:${at}`}
                className={goalLinkClass}
                href={url}
                target="_blank"
                rel="noreferrer"
              >
                {label}
              </a>
            ) : (
              <Tooltip key={`${sequence}:${at}`}>
                <TooltipTrigger render={<span className="text-muted-foreground" />}>
                  {label}
                </TooltipTrigger>
                <TooltipPopup>{revision}</TooltipPopup>
              </Tooltip>
            );
          })}
          {documents.map((file) => (
            <span key={file.path ?? file.artifactId ?? file.name} className="min-w-0">
              <PhaseDocument file={file} />
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function Phase({
  phase,
  last,
  open,
  onToggle,
  ...context
}: PhaseContext & {
  phase: GoalPhase;
  last: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const bodyId = useId();
  const tone = phaseTone(phase);
  const { text, claimed } = phaseHeadline(phase);
  const verdict = phaseVerdict(phase, context.goalDone);
  const Icon = ICON[phase.kind];
  return (
    <li className="relative pb-1.5 ps-8.5 @min-[33rem]/goal:ps-9.5">
      {!last && <span aria-hidden className="absolute start-3 top-6.5 -bottom-1 w-0.5 bg-border" />}
      <span
        aria-hidden
        className={cn(
          "absolute start-0 top-0.75 grid size-6.5 place-items-center rounded-full",
          TONE[tone].node,
        )}
      >
        {tone === "waiting" ? (
          <WorkStatusMark status="needs you" size="sm" decorative />
        ) : (
          <Icon className="size-3.5" />
        )}
        {tone === "running" && (
          <span className="absolute -inset-0.5 animate-spin rounded-full border-2 border-info border-t-transparent motion-reduce:animate-none" />
        )}
      </span>
      {/* Too narrow for one line, the name goes below, across the whole width. */}
      <div className="relative grid grid-cols-[minmax(0,1fr)_auto] gap-x-2.25 rounded-lg px-2 py-1.25 hover:bg-accent/60 @min-[33rem]/goal:flex @min-[33rem]/goal:items-center">
        {/* The button covers the row, so all of it toggles except the symbols above it. */}
        <button
          type="button"
          data-phase={phase.id}
          aria-expanded={open}
          aria-controls={bodyId}
          className="col-span-full row-start-1 min-w-0 cursor-pointer text-start outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring @min-[33rem]/goal:flex @min-[33rem]/goal:flex-1 @min-[33rem]/goal:items-center @min-[33rem]/goal:gap-2.25"
          onClick={onToggle}
        >
          <span
            className={cn(
              "block max-w-24 min-w-14 shrink-0 text-xs leading-6 font-semibold @min-[33rem]/goal:max-w-40",
              open ? "wrap-anywhere" : "truncate",
              TONE[tone].text,
            )}
          >
            {phaseLabel(phase)}
            {tone === "waiting" && <span className="sr-only">, waiting for you</span>}
          </span>
          <span
            className={cn(
              "min-w-0 flex-1 wrap-anywhere",
              open ? "block" : "line-clamp-2 @min-[33rem]/goal:line-clamp-1",
              !claimed && "text-muted-foreground",
            )}
          >
            {text}
          </span>
          {verdict && (
            <span className="hidden shrink-0 rounded-md border border-border px-1.5 text-xs whitespace-nowrap @min-[33rem]/goal:inline">
              {verdict}
            </span>
          )}
        </button>
        <span className="col-start-2 row-start-1 flex h-6 items-center gap-2.25">
          <ContributorGlyphs contributors={phase.contributors} />
          <PhaseTime phase={phase} />
        </span>
      </div>
      {open && (
        <div id={bodyId} className="px-2 pt-1.5 pb-3.5">
          <PhaseBody phase={phase} {...context} />
        </div>
      )}
    </li>
  );
}

const PLANNED_BY = { fresh_agent: "by a fresh agent", other_model: "by another model" } as const;

/** What is intended, in one quiet line without symbols, colours or times, which only real phases have. */
function PlannedPhases({
  planned,
  goalDone,
}: {
  planned: readonly GoalPlannedPhase[];
  goalDone: boolean;
}) {
  return (
    <p className="text-muted-foreground wrap-anywhere">
      {goalDone ? "Planned, but no result was recorded: " : "Planned: "}
      {planned.map(({ name, by }, index) => (
        <span key={name}>
          {index > 0 && ", then "}
          {name}
          {by && <span className="text-xs"> ({PLANNED_BY[by]})</span>}
        </span>
      ))}
    </p>
  );
}

/** A goal's phases, newest first, each opening in place. */
export function GoalPhaseList({
  phases,
  planned,
  next,
  goalDone,
  environmentId,
  goalId,
  report,
}: {
  phases: readonly GoalPhase[];
  planned: readonly GoalPlannedPhase[];
  next: string | null;
  goalDone: boolean;
  environmentId: EnvironmentId;
  goalId: GroupId;
  /** The report to open the list at. */
  report: number | undefined;
}) {
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const list = useRef<HTMLOListElement>(null);
  function showPhase(id: string) {
    flushSync(() => setToggled(new Map(toggled).set(id, true)));
    const row = list.current?.querySelector<HTMLElement>(`[data-phase="${CSS.escape(id)}"]`);
    row?.scrollIntoView({ block: "center" });
    row?.focus({ preventScroll: true });
  }
  const opened = useRef(false);
  const showReport = useEffectEvent((loaded: readonly GoalPhase[]) => {
    const phase = report === undefined ? undefined : phaseOfReport(loaded, report);
    if (!phase || opened.current) return;
    opened.current = true;
    showPhase(phase.id);
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- scrolls to the report that a link from the arc named, once its row is there
  useEffect(() => {
    const frame = requestAnimationFrame(() => showReport(phases));
    return () => cancelAnimationFrame(frame);
  }, [phases]);
  return (
    <ol ref={list} aria-label="Phases">
      {(next || planned.length > 0) && (
        <li className="relative pb-1.5 ps-8.5 @min-[33rem]/goal:ps-9.5">
          {phases.length > 0 && (
            <span aria-hidden className="absolute start-3 top-7.5 -bottom-1 w-0.5 bg-border" />
          )}
          <span
            aria-hidden
            className="absolute start-0 top-0.75 size-6.5 rounded-full border-2 border-dashed border-border"
          />
          <div className="space-y-1 px-2 pt-1.25 pb-2">
            {next && <p className="text-muted-foreground wrap-anywhere">Next: {next}</p>}
            {planned.length > 0 && <PlannedPhases {...{ planned, goalDone }} />}
          </div>
        </li>
      )}
      {phases.map((phase, index) => {
        const open = toggled.get(phase.id) ?? false;
        return (
          <Phase
            key={phase.id}
            phase={phase}
            last={index === phases.length - 1}
            {...{ phases, goalDone, environmentId, goalId }}
            onPhase={showPhase}
            open={open}
            onToggle={() => setToggled(new Map(toggled).set(phase.id, !open))}
          />
        );
      })}
    </ol>
  );
}
