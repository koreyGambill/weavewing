import type { EnvironmentId, GoalPhase, GoalPhaseKind, GoalPoint } from "@weave/contracts";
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
import { useId, useState } from "react";
import { cn } from "../../lib/utils";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentProviders } from "../../state/environments";
import { formatDayAwareTimestamp, formatShortTimestamp } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { ThreadGlyph } from "../ThreadGlyph";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { GoalPictureGallery } from "./GoalPictureGallery";
import {
  contributionLabel,
  contributorName,
  isPicture,
  PHASE_LABEL,
  phaseFiles,
  phaseHeadline,
  phasePoints,
  phaseTone,
  phaseVerdict,
  phaseWorkedMs,
  reportParts,
  workedLabel,
  type PhaseFile,
  type PhaseTone,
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
          ?.name.replace(/^Claude /, "") ?? slug);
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
    <span className="hidden shrink-0 items-center @min-[33rem]/goal:flex">
      {contributors.slice(0, GLYPH_LIMIT).map((contributor) => (
        <ContributorGlyph key={contributor.thread.threadId} contributor={contributor} />
      ))}
      {rest.length > 0 && (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                role="img"
                aria-label={names.join(", ")}
                className="relative z-1 ps-0.5 text-xs tabular-nums text-muted-foreground"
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

const POINT_LIMIT = 5;
const POINT_MARK = {
  open: { label: "Open", icon: null, look: "border-destructive" },
  done: { label: "Done", icon: CheckIcon, look: "border-success text-success" },
  left_out: { label: "Left out", icon: MinusIcon, look: "border-border text-muted-foreground" },
} as const;

function Points({ points }: { points: readonly GoalPoint[] }) {
  const [all, setAll] = useState(false);
  if (points.length === 0) return null;
  const count = (state: GoalPoint["state"]) =>
    points.filter((point) => point.state === state).length;
  const open = count("open");
  const shown = all ? points : points.slice(0, POINT_LIMIT);
  return (
    <div className="rounded-lg border border-border bg-card px-3.5 py-3">
      {open > 0 && (
        <>
          <p className="font-semibold">
            {open} of {points.length} {points.length === 1 ? "point" : "points"} still open
          </p>
          <div aria-hidden className="my-2.5 flex h-1.5 gap-0.75">
            {(["open", "done", "left_out"] as const).map(
              (state) =>
                count(state) > 0 && (
                  <span
                    key={state}
                    className={cn(
                      "rounded-full",
                      state === "open"
                        ? "bg-destructive"
                        : state === "done"
                          ? "bg-success"
                          : "bg-border",
                    )}
                    style={{ flexGrow: count(state) }}
                  />
                ),
            )}
          </div>
        </>
      )}
      <ul aria-label="Points">
        {shown.map(({ text, state }) => {
          const { label, icon: Icon, look } = POINT_MARK[state];
          return (
            <li
              key={`${state} ${text}`}
              className={cn(
                "flex items-start gap-2.25 py-0.75",
                state === "left_out" && "text-muted-foreground",
              )}
            >
              <span
                role="img"
                aria-label={label}
                className={cn(
                  "mt-0.75 grid size-3.75 shrink-0 place-items-center rounded-full border",
                  look,
                )}
              >
                {Icon && <Icon className="size-2.5" strokeWidth={3} />}
              </span>
              <span className="min-w-0 wrap-anywhere">
                {text}
                {state === "left_out" && " · left out on purpose"}
              </span>
            </li>
          );
        })}
      </ul>
      {points.length > POINT_LIMIT && (
        <Button size="xs" variant="ghost-muted" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${points.length}`}
        </Button>
      )}
    </div>
  );
}

function ContributorRow({ contributor, name }: { contributor: Contributor; name: string }) {
  const { thread, state, workedMs } = contributor;
  return (
    <li className="flex flex-wrap items-center gap-x-2.25 gap-y-0.5 py-1">
      <ContributorGlyph contributor={contributor} />
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="font-semibold">{name}</span>{" "}
        <span className="text-muted-foreground">{contributionLabel(contributor)}</span>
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
    <div className="rounded-lg border border-border bg-card px-3.5 py-3">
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

/** Files other than pictures, opened the way a file link in chat opens. */
function FileLinks({ files }: { files: readonly PhaseFile[] }) {
  return files.map(({ name, path, thread }) => (
    <span key={path ?? name} className="min-w-0">
      {path === undefined ? (
        name
      ) : (
        <ChatMarkdown inline text={`[File](<${path}>)`} cwd={undefined} threadRef={thread} />
      )}
    </span>
  ));
}

function PhaseBody({ phase, environmentId }: { phase: GoalPhase; environmentId: EnvironmentId }) {
  const modelName = useModelName(environmentId);
  const { answer, contributors, results } = phase;
  if (answer)
    return (
      <div className="space-y-2">
        {answer.question && (
          <p className="max-w-[62ch] text-muted-foreground wrap-anywhere">{answer.question}</p>
        )}
        <blockquote className="max-w-[62ch] border-s-3 border-warning ps-3 whitespace-pre-line wrap-anywhere">
          {answer.text}
        </blockquote>
        {answer.thread && (
          <p className="text-xs">
            {answer.messageId ? (
              <span className={goalLinkClass}>
                <MessageRevealLink
                  thread={answer.thread}
                  messageId={answer.messageId}
                  tooltip="Shows your message in its thread"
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
  const details = results.flatMap(({ sequence, at, report }, index) => {
    const { headline, detail } = reportParts(report.summary);
    // The last report's headline is the phase's own line; an earlier one is said only here.
    const text = index === results.length - 1 ? detail : [headline, detail].join("\n");
    return text.trim() ? [{ key: `${sequence}:${at}`, text: text.trim() }] : [];
  });
  const changes = results.filter(({ report }) => report.revision || report.url);
  const documents = files.filter((file) => !isPicture(file));
  return (
    <div className="space-y-2.5">
      {details.map(({ key, text }) => (
        <p key={key} className="max-w-[62ch] whitespace-pre-line wrap-anywhere">
          {text}
        </p>
      ))}
      <Points points={phasePoints(phase)} />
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
          <FileLinks files={documents} />
        </div>
      )}
    </div>
  );
}

function Phase({
  phase,
  last,
  environmentId,
  open,
  onToggle,
}: {
  phase: GoalPhase;
  last: boolean;
  environmentId: EnvironmentId;
  open: boolean;
  onToggle: () => void;
}) {
  const bodyId = useId();
  const tone = phaseTone(phase);
  const { text, claimed } = phaseHeadline(phase);
  const verdict = phaseVerdict(phase);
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
        <Icon className="size-3.5" />
        {tone === "running" && (
          <span className="absolute -inset-0.5 animate-spin rounded-full border-2 border-info border-t-transparent motion-reduce:animate-none" />
        )}
      </span>
      <div className="relative flex items-center gap-2.25 rounded-lg px-2 py-1.25 hover:bg-accent/60">
        {/* The button covers the row, so all of it toggles except the symbols above it. */}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.25 text-start outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
          onClick={onToggle}
        >
          <span className={cn("w-14 shrink-0 text-xs font-semibold", TONE[tone].text)}>
            {PHASE_LABEL[phase.kind]}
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
          <PhaseBody phase={phase} environmentId={environmentId} />
        </div>
      )}
    </li>
  );
}

/** A goal's phases, newest first, each opening in place. */
export function GoalPhaseList({
  phases,
  next,
  environmentId,
}: {
  phases: readonly GoalPhase[];
  next: string | null;
  environmentId: EnvironmentId;
}) {
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  return (
    <ol aria-label="Phases">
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
            environmentId={environmentId}
            open={open}
            onToggle={() => setToggled(new Map(toggled).set(phase.id, !open))}
          />
        );
      })}
    </ol>
  );
}
