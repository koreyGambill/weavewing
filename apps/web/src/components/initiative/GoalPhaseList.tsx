import type { EnvironmentId, GoalFindingState, GoalPhase, GoalPhaseKind } from "@weave/contracts";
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
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { cn } from "../../lib/utils";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentProviders } from "../../state/environments";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { formatDayAwareTimestamp, formatShortTimestamp } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { RelativeTime } from "../RelativeTime";
import { ThreadGlyph } from "../ThreadGlyph";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { WorkStatusMark } from "../WorkStatusMark";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { GoalPictureGallery } from "./GoalPictureGallery";
import {
  contributionLabel,
  contributorName,
  fileLink,
  findingsLabel,
  isPicture,
  outcomeLabel,
  phaseDetails,
  phaseFiles,
  phaseHeadline,
  phaseLabel,
  phaseTone,
  phaseVerdict,
  phaseWorkedMs,
  unfixedWords,
  workedLabel,
  type PhaseFile,
  type PhaseTone,
  type WaitingThreads,
} from "./goalPhases.logic";
import { MessageRevealLink } from "./RecordingTurnLink";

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

const goalLinkClass =
  "cursor-pointer rounded-sm text-foreground underline decoration-border underline-offset-3 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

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
  const { startedAt, endedAt, contributors } = phase;
  const worked = phaseWorkedMs(phase);
  const text =
    endedAt === null
      ? `since ${formatShortTimestamp(startedAt, format)}`
      : contributors.length === 0
        ? formatDayAwareTimestamp(startedAt, format)
        : workedLabel(worked);
  const started = new Date(startedAt).toLocaleString();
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
        {endedAt === null || contributors.length === 0
          ? started
          : `${started} to ${new Date(endedAt).toLocaleString()}`}
      </TooltipPopup>
    </Tooltip>
  );
}

const FINDING_LIMIT = 5;
const FINDING_MARK = {
  not_fixed: { icon: null, look: "border-destructive", bar: "bg-destructive" },
  fixed: { icon: CheckIcon, look: "border-success text-success", bar: "bg-success" },
  left_out: { icon: MinusIcon, look: "border-border text-muted-foreground", bar: "bg-border" },
} as const;
const FINDING_ORDER = ["not_fixed", "fixed", "left_out"] as const;

/** What a review or test found. The list is the record of its moment; the marks are of today. */
function Findings({
  findings,
  phases,
  goalDone,
  onPhase,
}: {
  findings: GoalPhase["findings"];
  phases: readonly GoalPhase[];
  goalDone: boolean;
  onPhase: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  if (findings.length === 0) return null;
  const count = (state: GoalFindingState) =>
    findings.filter((finding) => finding.state === state).length;
  const sorted = FINDING_ORDER.flatMap((state) =>
    findings.filter((finding) => finding.state === state),
  );
  const words = {
    not_fixed: unfixedWords(goalDone),
    fixed: "Fixed",
    left_out: "Left out on purpose",
  };
  return (
    <div className="rounded-lg border border-border bg-accent/40 px-3.5 py-3">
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
      <ul aria-label="Findings">
        {(all ? sorted : sorted.slice(0, FINDING_LIMIT)).map(
          ({ number, text, state, reason, settledBy }) => {
            const { icon: Icon, look } = FINDING_MARK[state];
            const by = phases.find(({ id }) => id === settledBy);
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
                        aria-label={words[state]}
                        className={cn(
                          "mt-0.75 grid size-3.75 shrink-0 place-items-center rounded-full border",
                          state === "not_fixed" && goalDone ? "border-muted-foreground" : look,
                        )}
                      />
                    }
                  >
                    {Icon && <Icon className="size-2.5" strokeWidth={3} />}
                  </TooltipTrigger>
                  <TooltipPopup>{words[state]}</TooltipPopup>
                </Tooltip>
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {text}
                  {(by || reason || state === "left_out") && (
                    <span className="block text-xs text-muted-foreground">
                      {state === "left_out" && "Left out on purpose"}
                      {state === "not_fixed" && by && "Not fixed after all"}
                      {state === "fixed" && by && "Fixed"}
                      {by && (
                        <>
                          {" in "}
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <button
                                  type="button"
                                  className={goalLinkClass}
                                  onClick={() => onPhase(by.id)}
                                />
                              }
                            >
                              {phaseLabel(by)}
                            </TooltipTrigger>
                            <TooltipPopup className="max-w-80 break-words">
                              {phaseHeadline(by).text}
                            </TooltipPopup>
                          </Tooltip>
                          {", "}
                          <RelativeTime timestamp={by.endedAt ?? by.startedAt} />
                        </>
                      )}
                      {reason && `${by || state === "left_out" ? ": " : ""}${reason}`}
                    </span>
                  )}
                </span>
              </li>
            );
          },
        )}
      </ul>
      {findings.length > FINDING_LIMIT && (
        <div className="-ms-2">
          <Button size="xs" variant="ghost-muted" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${findings.length}`}
          </Button>
        </div>
      )}
    </div>
  );
}

function ContributorRow({
  contributor,
  waiting,
  name,
}: {
  contributor: Contributor;
  waiting: boolean;
  name: string;
}) {
  const { thread, state, workedMs } = contributor;
  return (
    <li className="flex flex-wrap items-center gap-x-2.25 gap-y-0.5 py-1">
      <ContributorGlyph contributor={contributor} />
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="font-semibold">{name}</span>{" "}
        <span className="text-muted-foreground">{contributionLabel(contributor, waiting)}</span>
      </span>
      {(workedMs > 0 || state !== "running") && (
        <span className="text-xs whitespace-nowrap tabular-nums text-muted-foreground">
          {workedLabel(workedMs)}
        </span>
      )}
      <ThreadOpenLink className={cn(goalLinkClass, "text-xs")} thread={thread}>
        Open thread
      </ThreadOpenLink>
    </li>
  );
}

/** The start of what an agent wrote last, for a phase it reported no result for. */
function ReportStart({ contributor, named }: { contributor: Contributor; named: boolean }) {
  const { report, thread, title } = contributor;
  if (!report) return null;
  return (
    <div className="rounded-lg border border-border bg-accent/40 px-3.5 py-3">
      {named && <p className="pb-1 font-semibold wrap-anywhere">{title}</p>}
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

/** What a result said of its work, and the thread that said it. */
export function ResultSource({
  result: { thread, report },
  contributors,
}: {
  result: GoalPhase["results"][number];
  contributors: readonly Contributor[];
}) {
  const author = contributors.find(
    (contributor) => contributor.thread.threadId === thread?.threadId,
  );
  return (
    <p className="text-xs text-muted-foreground wrap-anywhere">
      {outcomeLabel(report)}
      {" · reported by "}
      {thread ? (
        <ThreadOpenLink className={goalLinkClass} thread={thread}>
          {author ? author.title : "a thread"}
        </ThreadOpenLink>
      ) : (
        "you"
      )}
    </p>
  );
}

interface PhaseContext {
  /** Every phase, for the ones a finding names. */
  phases: readonly GoalPhase[];
  goalDone: boolean;
  waiting: WaitingThreads;
  environmentId: EnvironmentId;
  onPhase: (id: string) => void;
}

function PhaseBody({
  phase,
  phases,
  goalDone,
  waiting,
  environmentId,
  onPhase,
}: PhaseContext & { phase: GoalPhase }) {
  const modelName = useModelName(environmentId);
  const { answer, contributors, results } = phase;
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
  const reporters = new Set(results.map(({ thread }) => thread?.threadId));
  const silent = contributors.filter(
    ({ thread, state }) => state !== "running" && !reporters.has(thread.threadId),
  );
  const changes = results.filter(({ report }) => report.revision || report.url);
  const documents = files.filter((file) => !isPicture(file));
  return (
    <div className="space-y-2.5">
      {phaseDetails(phase).map(({ result, text }) => (
        <div key={`${result.sequence}:${result.at}`} className="max-w-[62ch]">
          {text && <p className="whitespace-pre-line wrap-anywhere">{text}</p>}
          <ResultSource result={result} contributors={contributors} />
        </div>
      ))}
      <Findings findings={phase.findings} {...{ phases, goalDone, onPhase }} />
      {silent.map((contributor) => (
        <ReportStart
          key={contributor.thread.threadId}
          contributor={contributor}
          named={contributors.length > 1}
        />
      ))}
      <GoalPictureGallery files={files.filter(isPicture)} environmentId={environmentId} />
      {contributors.length > 0 && (
        <ul aria-label="Who contributed">
          {contributors.map((contributor) => (
            <ContributorRow
              key={contributor.thread.threadId}
              contributor={contributor}
              waiting={waiting.has(contributor.thread.threadId)}
              name={modelName(contributor.model)}
            />
          ))}
        </ul>
      )}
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
  const tone = phaseTone(phase, context.waiting);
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
      <div className="relative flex items-center gap-2.25 rounded-lg px-2 py-1.25 hover:bg-accent/60">
        {/* The button covers the row, so all of it toggles except the symbols above it. */}
        <button
          type="button"
          data-phase={phase.id}
          aria-expanded={open}
          aria-controls={bodyId}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.25 text-start outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
          onClick={onToggle}
        >
          <span
            className={cn(
              "max-w-24 min-w-14 shrink-0 text-xs font-semibold @min-[33rem]/goal:max-w-40",
              open ? "wrap-anywhere" : "truncate",
              TONE[tone].text,
            )}
          >
            {phaseLabel(phase)}
            {tone === "waiting" && <span className="sr-only">, waiting for you</span>}
          </span>
          <span
            className={cn(
              "min-w-0 flex-1",
              open ? "wrap-anywhere" : "truncate",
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
        <ContributorGlyphs contributors={phase.contributors} />
        <PhaseTime phase={phase} />
      </div>
      {open && (
        <div id={bodyId} className="px-2 pt-1.5 pb-3.5">
          <PhaseBody phase={phase} {...context} />
        </div>
      )}
    </li>
  );
}

/** A goal's phases, newest first, each opening in place. */
export function GoalPhaseList({
  phases,
  next,
  goalDone,
  waiting,
  environmentId,
}: {
  phases: readonly GoalPhase[];
  next: string | null;
  goalDone: boolean;
  waiting: WaitingThreads;
  environmentId: EnvironmentId;
}) {
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const list = useRef<HTMLOListElement>(null);
  function showPhase(id: string) {
    flushSync(() => setToggled(new Map(toggled).set(id, true)));
    const row = list.current?.querySelector<HTMLElement>(`[data-phase="${CSS.escape(id)}"]`);
    row?.scrollIntoView({ block: "center" });
    row?.focus({ preventScroll: true });
  }
  return (
    <ol ref={list} aria-label="Phases">
      {next && (
        <li className="relative pb-1.5 ps-8.5 @min-[33rem]/goal:ps-9.5">
          {phases.length > 0 && (
            <span aria-hidden className="absolute start-3 top-7.5 -bottom-1 w-0.5 bg-border" />
          )}
          <span
            aria-hidden
            className="absolute start-0 top-0.75 size-6.5 rounded-full border-2 border-dashed border-border"
          />
          <p className="px-2 pt-1.25 pb-2 text-muted-foreground wrap-anywhere">Next: {next}</p>
        </li>
      )}
      {phases.map((phase, index) => {
        const open = toggled.get(phase.id) ?? false;
        return (
          <Phase
            key={phase.id}
            phase={phase}
            last={index === phases.length - 1}
            {...{ phases, goalDone, waiting, environmentId }}
            onPhase={showPhase}
            open={open}
            onToggle={() => setToggled(new Map(toggled).set(phase.id, !open))}
          />
        );
      })}
    </ol>
  );
}
