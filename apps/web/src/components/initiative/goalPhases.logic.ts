import {
  GOAL_PHASE_LABEL as PHASE_LABEL,
  MAX_GOAL_PHASES,
  type GoalFindingState,
  type GoalPhase,
  type GoalPhaseKind,
  type GoalPhases,
  type GoalResultFile,
  type ScopedThreadRef,
} from "@weave/contracts";

export type PhaseTone = "running" | "waiting" | "you" | "good" | "bad" | "quiet";

const isChecking = (kind: GoalPhaseKind) => kind === "review" || kind === "test";

type Result = GoalPhase["results"][number];

/**
 * How a check ended. Once nothing that it found is left to fix, a failed review is settled, but a
 * failed test still has to pass.
 */
function checkTone(
  { report }: Result,
  { findings, fromEarlier }: Pick<GoalPhase, "findings" | "fromEarlier">,
): "good" | "bad" | "quiet" {
  // What it found not fixed counts as its finding, whoever raised it.
  const numbers = new Set([
    ...(report.findings?.map(({ number }) => number) ?? []),
    ...(report.fixes?.flatMap(({ finding, state }) => (state === "not_fixed" ? [finding] : [])) ??
      []),
  ]);
  const found = [...findings, ...(fromEarlier?.findings ?? [])].filter(({ number }) =>
    numbers.has(number),
  );
  if (found.some(({ state }) => state === "not_fixed")) return "bad";
  if (report.result === "passed") return "good";
  if (report.result !== "failed" && report.result !== "partial") return "quiet";
  if (found.length === 0) return "bad";
  return report.kind === "review" ? "good" : "quiet";
}

const threadOf = ({ thread }: Result) => thread && `${thread.environmentId}:${thread.threadId}`;

/**
 * The result that speaks for one kind of work in a phase: the last one, but of a check the worst of
 * its contributors' own last ones, so nobody's pass hides another's failure.
 */
function speakingResult(phase: GoalPhase, kind: GoalPhaseKind) {
  const { results } = phase;
  const own = results.filter(({ report }) => report.kind === kind);
  if (!isChecking(kind)) return own.at(-1);
  const last = own.filter(
    (result, index) => !own.slice(index + 1).some((later) => threadOf(later) === threadOf(result)),
  );
  const ended = (tone: string) => last.findLast((result) => checkTone(result, phase) === tone);
  return ended("bad") ?? ended("quiet") ?? ended("good");
}

const leadingResult = (phase: GoalPhase) =>
  speakingResult(phase, phase.kind) ?? phase.results.at(-1);

/** Whether only an agent says that the user decided or answered this. */
const agentsWord = (answer: GoalPhase["answer"]) =>
  answer?.reportedByAgent === true && answer.decision?.source !== "yours";

/** What a phase is called: the name its agent gave it, or its kind of work. */
export const phaseLabel = (phase: GoalPhase) =>
  (agentsWord(phase.answer) ? "Agent" : undefined) ??
  leadingResult(phase)?.report.name ??
  phase.results.findLast(({ report }) => report.name)?.report.name ??
  PHASE_LABEL[phase.kind];

const isDelivery = (kind: GoalPhaseKind) =>
  kind === "landing" || kind === "release" || kind === "install";

/** The kinds of check a phase holds, each with the result that speaks for it, if there is one. */
function phaseChecks(phase: GoalPhase) {
  const { kind, contributors, results } = phase;
  const kinds = new Set([
    ...contributors.map((contributor) => contributor.kind),
    ...results.map(({ report }) => report.kind),
    kind,
  ]);
  return (["review", "test"] as const)
    .filter((check) => kinds.has(check))
    .map((check) => {
      const result = speakingResult(phase, check);
      return { kind: check, result, tone: result ? checkTone(result, phase) : "quiet" };
    });
}

/** Whether everyone still at work on a phase waits for the user. */
const phaseWaits = ({ contributors }: GoalPhase) =>
  contributors.some(({ state }) => state === "waiting") &&
  contributors.every(({ state }) => state !== "running");

/** Colour says how a phase ended only as far as that is known: a check without a verdict stays grey. */
export function phaseTone(phase: GoalPhase): PhaseTone {
  const { kind, endedAt, contributors, findings, answer } = phase;
  if (kind === "you") return agentsWord(answer) ? "quiet" : "you";
  if (endedAt === null) return phaseWaits(phase) ? "waiting" : "running";
  if (isChecking(kind)) {
    if (findings.some(({ state }) => state === "not_fixed")) return "bad";
    const checks = phaseChecks(phase);
    if (checks.some(({ tone }) => tone === "bad")) return "bad";
    return checks.every(({ tone }) => tone === "good") ? "good" : "quiet";
  }
  const leading = leadingResult(phase);
  const outcome = leading?.report.result;
  if (outcome === "failed" || outcome === "partial") return "bad";
  if (outcome === "passed") return "good";
  if (outcome === "skipped" || (isDelivery(kind) && !leading?.completion)) return "quiet";
  return contributors.at(-1)?.state === "stopped" ? "quiet" : "good";
}

const SAID = { passed: "passed", failed: "failed", partial: "partly", skipped: "skipped" } as const;

/** A result's kind and outcome, such as "Test failed"; just the kind when it gave no outcome. */
const outcomeLabel = ({ kind, result }: GoalPhase["results"][number]["report"]) =>
  result === undefined ? PHASE_LABEL[kind] : `${PHASE_LABEL[kind]} ${SAID[result]}`;

/** A report's first line, and what it says after it. */
export function reportParts(summary: string) {
  const [headline = "", ...rest] = summary.trim().split("\n");
  return { headline: headline.trim(), detail: rest.join("\n").trim() };
}

/** What a phase achieved in one line. `claimed` marks an agent's own words. */
export function phaseHeadline(phase: GoalPhase) {
  const { contributors, answer } = phase;
  // The message itself can quote someone, so only its reader decides what of it the user says.
  if (answer?.decision?.source === "yours")
    return { text: `Your message, recorded as: ${answer.text.split("\n")[0]}`, claimed: false };
  if (answer)
    return answer.reportedByAgent
      ? { text: `Reported by an agent: ${answer.text.split("\n")[0]}`, claimed: false }
      : { text: `“${answer.text.split("\n")[0]}”`, claimed: true };
  const last = leadingResult(phase);
  if (last) return { text: reportParts(last.report.summary).headline, claimed: true };
  const [first] = contributors;
  const others = contributors.length - 1;
  return {
    text: `${first?.title ?? "Work"}${others > 0 ? `, and ${others} more` : ""}`,
    claimed: false,
  };
}

/** What a contributing thread is and what it is called, for its symbol's popup and name. */
export const contributorName = ({
  subagent,
  title,
}: Pick<GoalPhase["contributors"][number], "subagent" | "title">) =>
  `${subagent ? "Subagent" : "Thread"} “${title}”`;

/** A check that said no and named nothing, which no count of findings may hide. */
const failsWithoutFinding = (phase: GoalPhase) =>
  phase.results.some(
    (result) =>
      isChecking(result.report.kind) &&
      !result.report.findings?.length &&
      !result.report.fixes?.some(({ state }) => state === "not_fixed") &&
      speakingResult(phase, result.report.kind) === result &&
      checkTone(result, phase) === "bad",
  );

/** The short verdict beside a phase; null when nothing was reported. */
export function phaseVerdict(phase: GoalPhase, goalDone: boolean) {
  const count = (state: GoalFindingState) =>
    phase.findings.filter((finding) => finding.state === state).length;
  const unfixed = count("not_fixed");
  const earlier = phase.fromEarlier;
  if (
    earlier &&
    earlier.fixed + earlier.fixedSince + earlier.notFixed > 0 &&
    !failsWithoutFinding(phase)
  ) {
    const left = unfixed + earlier.notFixed;
    return [
      phase.findings.length > 0 ? `${phase.findings.length} new` : "Nothing new",
      left > 0 && `${left} ${unfixedWords(goalDone).toLowerCase().replace(" yet", "")}`,
      earlier.fixed > 0 && `${earlier.fixed} earlier fixed`,
      earlier.fixedSince > 0 && `${earlier.fixedSince} fixed since`,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (unfixed > 0) return `${unfixed} ${goalDone ? "not recorded as fixed" : "to fix"}`;
  const checks = phaseChecks(phase);
  if (count("fixed") > 0 && checks.every(({ tone }) => tone !== "bad"))
    return `${count("fixed")} fixed`;
  if (isChecking(phase.kind) && checks.length > 1)
    return phase.results.length === 0
      ? null
      : checks
          .map(({ kind, result }) =>
            result ? outcomeLabel(result.report) : `${PHASE_LABEL[kind]} not reported`,
          )
          .join(" · ");
  const outcome = leadingResult(phase)?.report.result;
  if (outcome === "failed") return "Failed";
  if (outcome === "partial") return "Partly";
  return isChecking(phase.kind) && outcome === "passed" ? "Passed" : null;
}

const DELIVERED: Partial<Record<GoalPhaseKind, string>> = {
  landing: "Landed",
  release: "Released",
  install: "Installed",
};

/** One result's outcome in a word or two, as its contributor's line shows it. */
function ownOutcome({ report, completion }: Result) {
  const { kind, result, findings, fixes } = report;
  if (result === undefined) return completion ? (DELIVERED[kind] ?? null) : null;
  if (result === "skipped") return "Skipped";
  if (result === "passed") return DELIVERED[kind] ?? (isChecking(kind) ? "Passed" : "Done");
  const found = findings?.length || fixes?.some(({ state }) => state === "not_fixed");
  if (isChecking(kind) && found) return "Found something";
  return result === "failed" ? "Failed" : "Partly";
}

/** How a contributor's own part ended: its last word on each kind of work, or what it does now. */
export function contributorOutcome(
  phase: GoalPhase,
  { thread, state }: GoalPhase["contributors"][number],
): { text: string; tone: "good" | "bad" | "quiet" } | null {
  if (state === "running") return { text: "Working", tone: "quiet" };
  if (state === "waiting") return { text: "Waits for you", tone: "quiet" };
  const own = resultsOf(phase, thread);
  const last = [...new Map(own.map((result) => [result.report.kind, result])).values()];
  const outcomes = last.flatMap((result) => {
    const text = ownOutcome(result);
    if (text === null) return [];
    const { result: outcome, kind } = result.report;
    const tone =
      outcome === "failed" || outcome === "partial"
        ? isChecking(kind) && checkTone(result, phase) !== "bad"
          ? "quiet"
          : "bad"
        : outcome === "skipped"
          ? "quiet"
          : "good";
    return [{ text: last.length > 1 ? `${PHASE_LABEL[kind]}: ${text}` : text, tone } as const];
  });
  if (outcomes.length > 0)
    return {
      text: outcomes.map(({ text }) => text).join(" · "),
      tone: outcomes.some(({ tone }) => tone === "bad")
        ? "bad"
        : outcomes.every(({ tone }) => tone === "good")
          ? "good"
          : "quiet",
    };
  if (state === "stopped") return { text: "Stopped", tone: "quiet" };
  if (own.length > 0 && isChecking(own.at(-1)!.report.kind))
    return { text: "No verdict", tone: "quiet" };
  return null;
}

const isSameThread = (a: ScopedThreadRef | null, b: ScopedThreadRef | null) =>
  a?.threadId === b?.threadId && a?.environmentId === b?.environmentId;

const resultsOf = ({ results }: Pick<GoalPhase, "results">, thread: ScopedThreadRef) =>
  results.filter((result) => isSameThread(result.thread, thread));

/**
 * How a finding is marked. A fix that only its own agent claims is not marked like one that a
 * reviewer confirmed.
 */
export const findingMark = ({
  state,
  settledBy,
  checkedBy,
}: Pick<GoalPhase["findings"][number], "state" | "settledBy" | "checkedBy">) =>
  state === "fixed" && settledBy !== null && checkedBy === undefined ? "claimed" : state;

/** Each result as an opened phase shows it, without the headline its row already has. */
export function phaseDetails(phase: GoalPhase) {
  const leading = leadingResult(phase);
  return phase.results.map((result) => {
    const { headline, detail } = reportParts(result.report.summary);
    return {
      result,
      text: result === leading ? detail : [headline, detail].filter(Boolean).join("\n"),
    };
  });
}

/** "10 found · 7 not fixed yet" */
export function findingsLabel(findings: GoalPhase["findings"], goalDone: boolean) {
  const unfixed = findings.filter(({ state }) => state === "not_fixed").length;
  return [
    `${findings.length} found`,
    unfixed > 0 ? `${unfixed} ${unfixedWords(goalDone).toLowerCase()}` : "nothing left to fix",
  ].join(" · ");
}

/** A finished goal cannot say a finding is still being fixed, nor that it was. */
export const unfixedWords = (goalDone: boolean) =>
  goalDone ? "Not recorded as fixed" : "Not fixed yet";

export interface PhaseFile extends GoalResultFile {
  /** The thread that named it, through whose access a file that was not kept is read. */
  readonly thread: ScopedThreadRef;
}

const PICTURE = /\.(?:png|jpe?g|gif|webp|avif)$/i;
export const isPicture = ({ attachmentId, artifactId, path, name }: GoalResultFile) =>
  attachmentId !== undefined || (artifactId === undefined && PICTURE.test(path ?? name));

/** A Markdown link to a file that a path cannot break out of. */
export function fileLink(path: string) {
  const name = path.split(/[\\/]/).at(-1) || path;
  return `[${name.replaceAll(/[\\[\]<>*_`]/g, "\\$&")}](<${path.replaceAll(/[\\<>]/g, "\\$&").replaceAll(/[\r\n]/g, "")}>)`;
}

/** Everything a phase shows or names, once each. A report's own files come before observed ones. */
export function phaseFiles({ results, contributors }: GoalPhase): readonly PhaseFile[] {
  const files = new Map<string, PhaseFile>();
  const add = (file: GoalResultFile, thread: ScopedThreadRef) => {
    const key = file.path ?? file.attachmentId ?? file.artifactId ?? file.name;
    if (!files.has(key)) files.set(key, { ...file, thread });
  };
  for (const { report, thread } of results)
    if (thread) for (const file of report.files ?? []) add(file, thread);
  for (const { files: shown, thread } of contributors) for (const file of shown) add(file, thread);
  return [...files.values()];
}

/** Every document a goal's phases name, once each, with the newest phase that named it. */
export function phaseDocuments(phases: readonly GoalPhase[]) {
  const documents = new Map<string, { file: PhaseFile; phase: GoalPhase }>();
  for (const phase of phases)
    for (const file of phaseFiles(phase)) {
      const key = file.path ?? `${file.thread.threadId}:${file.artifactId ?? file.name}`;
      if (!isPicture(file) && !documents.has(key)) documents.set(key, { file, phase });
    }
  return [...documents.values()];
}

/** How long work took, as "4 min", "2 h" or "1 h 30". */
export function workedLabel(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 || hours >= 10 ? `${hours} h` : `${hours} h ${String(rest).padStart(2, "0")}`;
}

/** The longest any one contributor worked, since several can work at once. */
export const phaseWorkedMs = ({ contributors }: GoalPhase) =>
  Math.max(0, ...contributors.map(({ workedMs }) => workedMs));

/** A goal's notes as its summary and, from a line that starts with "Next:", what comes next. */
export function goalSummary(notes: string) {
  const lines = notes.trim().split("\n");
  const at = lines.findLastIndex((line) => /^\s*next:\s*\S/i.test(line));
  if (at === -1) return { summary: notes.trim(), next: null };
  return {
    summary: lines
      .filter((_, index) => index !== at)
      .join("\n")
      .trim(),
    next: lines[at]!.trim().replace(/^next:\s*/i, ""),
  };
}

/** How many phases at hand a new read left out because newer ones took their place. */
export function pushedOutPhases(read: GoalPhases, atHand: GoalPhases) {
  const ids = new Set(read.phases.map(({ id }) => id));
  const oldest = atHand.phases.at(-1);
  if (read.earlier === 0 || oldest === undefined || ids.has(oldest.id)) return 0;
  return atHand.phases.filter(({ id }) => !ids.has(id)).length;
}

/** The phase that holds a report, by the report's number in its arc's history. */
export const phaseOfReport = (phases: readonly GoalPhase[], sequence: number) =>
  phases.find(({ results }) => results.some((result) => result.sequence === sequence));

/** The limit that reads `by` more phases; null once the server gives no more. */
export const largerRead = (limit: number, by: number) =>
  limit >= MAX_GOAL_PHASES ? null : Math.min(limit + by, MAX_GOAL_PHASES);

export interface EvidenceItem {
  readonly id: string;
  readonly at: string;
  readonly title: string;
  /** What kind of work it came from; null once its own name says what it shows. */
  readonly label: string | null;
  readonly tone: PhaseTone;
  readonly summary: string;
  readonly pictures: readonly PhaseFile[];
  readonly thread: ScopedThreadRef | null;
  readonly contributor: GoalPhase["contributors"][number] | undefined;
  readonly replaced: Result["replaced"];
  /** Unnamed and from before the last build that did not fail. */
  readonly beforeBuild: boolean;
}

/** Every result and shown picture of a goal's phases, newest first, and which of them still stand. */
export function evidenceTimeline({ phases }: Pick<GoalPhases, "phases">) {
  const items = phases.flatMap((phase): EvidenceItem[] => {
    const { contributors, results, corrected = [], startedAt, endedAt } = phase;
    const reported = [...results, ...corrected].map((result): EvidenceItem => {
      const { report, thread, at, sequence, replaced } = result;
      const { headline } = reportParts(report.summary);
      const outcome = report.result && isChecking(report.kind) ? `: ${SAID[report.result]}` : "";
      return {
        id: `result:${sequence}:${at}`,
        at,
        title: report.subject === undefined ? headline : `${report.subject}${outcome}`,
        label: report.subject === undefined ? (report.name ?? PHASE_LABEL[report.kind]) : null,
        tone: phaseTone({
          ...phase,
          kind: report.kind,
          endedAt: at,
          contributors: [],
          results: [result],
          findings: phase.findings.filter(({ number }) =>
            report.findings?.some((finding) => finding.number === number),
          ),
        }),
        summary: report.summary,
        pictures: thread
          ? (report.files ?? []).filter(isPicture).map((file) => ({ ...file, thread }))
          : [],
        thread,
        contributor: contributors.find((contributor) => isSameThread(contributor.thread, thread)),
        replaced,
        beforeBuild: result.beforeBuild === true,
      };
    });
    const named = new Set(
      reported.flatMap(({ pictures }) => pictures.flatMap(({ path }) => path ?? [])),
    );
    // Pictures an agent only showed in its message, which no result claims to stand for anything.
    const shown = contributors.flatMap((contributor): EvidenceItem[] => {
      const { thread, files } = contributor;
      const pictures = files.flatMap((file) =>
        isPicture(file) && !(file.path !== undefined && named.has(file.path))
          ? [{ ...file, thread }]
          : [],
      );
      const at = endedAt ?? startedAt;
      return pictures.length === 0
        ? []
        : [
            {
              id: `shown:${phase.id}:${thread.threadId}`,
              at,
              title:
                pictures.length === 1 ? "A picture from its message" : "Pictures from its message",
              label: phaseLabel(phase),
              tone: "quiet",
              summary: "",
              pictures,
              thread,
              contributor,
              replaced: undefined,
              beforeBuild: contributor.beforeBuild === true,
            },
          ];
    });
    return [...reported, ...shown];
  });
  const sorted = items.toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const stands = ({ replaced, beforeBuild }: EvidenceItem) =>
    replaced === undefined && !beforeBuild;
  return { latest: sorted.filter(stands), earlier: sorted.filter((item) => !stands(item)) };
}

/** Why a piece of evidence no longer leads, as words around the time it was replaced. */
export function evidenceNote({ replaced, beforeBuild }: EvidenceItem) {
  if (replaced?.corrected)
    return {
      before: replaced.corrected === "by_itself" ? "Corrected by its agent" : "Corrected",
      at: replaced.at,
      after: "",
    };
  if (replaced)
    return {
      before: "Replaced",
      at: replaced.at,
      after: ` by a newer one${replaced.result ? `, which ${WHICH[replaced.result]}` : ""}`,
    };
  return beforeBuild ? { before: "From before the latest build", at: null, after: "" } : null;
}

const WHICH = {
  passed: "passed",
  failed: "failed",
  partial: "passed in part",
  skipped: "was skipped",
} as const;
