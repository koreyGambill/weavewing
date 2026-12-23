import type {
  GoalFindingState,
  GoalPhase,
  GoalPhaseKind,
  GoalResultFile,
  ScopedThreadRef,
} from "@weave/contracts";

export const PHASE_LABEL: Record<GoalPhaseKind, string> = {
  implementation: "Build",
  review: "Review",
  test: "Test",
  design: "Design",
  research: "Research",
  landing: "Land",
  release: "Release",
  install: "Install",
  other: "Work",
  you: "You",
};

export type PhaseTone = "running" | "waiting" | "you" | "good" | "bad" | "quiet";

/** Threads that have stopped on the user, by id. */
export type WaitingThreads = ReadonlySet<string>;

const isChecking = (kind: GoalPhaseKind) => kind === "review" || kind === "test";

/** The result that speaks for a phase: the last one about its own kind of work. */
const leadingResult = ({ kind, results }: GoalPhase) =>
  results.findLast(({ report }) => report.kind === kind) ?? results.at(-1);

/** What a phase is called: the name its agent gave it, or its kind of work. */
export const phaseLabel = (phase: GoalPhase) =>
  (phase.answer?.reportedByAgent ? "Agent" : undefined) ??
  leadingResult(phase)?.report.name ??
  phase.results.findLast(({ report }) => report.name)?.report.name ??
  PHASE_LABEL[phase.kind];

const isDelivery = (kind: GoalPhaseKind) =>
  kind === "landing" || kind === "release" || kind === "install";

/** The kinds of check a phase holds, each with the last result about it, if there is one. */
function phaseChecks({ kind, contributors, results }: GoalPhase) {
  const kinds = new Set([
    ...contributors.map((contributor) => contributor.kind),
    ...results.map(({ report }) => report.kind),
    kind,
  ]);
  return (["review", "test"] as const)
    .filter((check) => kinds.has(check))
    .map((check) => ({
      kind: check,
      result: results.findLast(({ report }) => report.kind === check),
    }));
}

/** How a check ended: a failed one is good again once nothing that it found is left to fix. */
function checkTone(
  result: GoalPhase["results"][number] | undefined,
  findings: GoalPhase["findings"],
): "good" | "bad" | "quiet" {
  if (!result) return "quiet";
  const numbers = new Set(result.report.findings?.map(({ number }) => number));
  const found = findings.filter(({ number }) => numbers.has(number));
  if (found.some(({ state }) => state === "not_fixed")) return "bad";
  const outcome = result.report.result;
  if (outcome === "passed") return "good";
  if (outcome === "failed" || outcome === "partial") return found.length > 0 ? "good" : "bad";
  return "quiet";
}

/** Whether everyone still at work on a phase waits for the user. */
const phaseWaits = ({ endedAt, contributors }: GoalPhase, waiting: WaitingThreads) =>
  endedAt === null &&
  contributors.some(({ state }) => state === "running") &&
  contributors.every(({ state, thread }) => state !== "running" || waiting.has(thread.threadId));

/** Colour says how a phase ended only as far as that is known: a check without a verdict stays grey. */
export function phaseTone(phase: GoalPhase, waiting: WaitingThreads = new Set()): PhaseTone {
  const { kind, endedAt, contributors, findings, answer } = phase;
  if (kind === "you") return answer?.reportedByAgent ? "quiet" : "you";
  if (endedAt === null) return phaseWaits(phase, waiting) ? "waiting" : "running";
  if (isChecking(kind)) {
    if (findings.some(({ state }) => state === "not_fixed")) return "bad";
    const tones = phaseChecks(phase).map(({ result }) => checkTone(result, findings));
    return tones.includes("bad")
      ? "bad"
      : tones.every((tone) => tone === "good")
        ? "good"
        : "quiet";
  }
  const leading = leadingResult(phase);
  const outcome = leading?.report.result;
  if (outcome === "failed" || outcome === "partial") return "bad";
  if (outcome === "passed") return "good";
  if (outcome === "skipped" || (isDelivery(kind) && !leading?.completion)) return "quiet";
  return contributors.at(-1)?.state === "stopped" ? "quiet" : "good";
}

const OUTCOME = {
  passed: "passed",
  failed: "failed",
  partial: "partly",
  skipped: "skipped",
} as const;

/** A result's kind and outcome, such as "Test failed"; just the kind when it gave no outcome. */
export const outcomeLabel = ({ kind, result }: GoalPhase["results"][number]["report"]) =>
  result === undefined ? PHASE_LABEL[kind] : `${PHASE_LABEL[kind]} ${OUTCOME[result]}`;

/** A report's first line, and what it says after it. */
export function reportParts(summary: string) {
  const [headline = "", ...rest] = summary.trim().split("\n");
  return { headline: headline.trim(), detail: rest.join("\n").trim() };
}

/** What a phase achieved in one line. `claimed` marks an agent's own words. */
export function phaseHeadline(phase: GoalPhase) {
  const { contributors, answer } = phase;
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

/** The short verdict beside a phase; null when nothing was reported. */
export function phaseVerdict(phase: GoalPhase, goalDone: boolean) {
  const count = (state: GoalFindingState) =>
    phase.findings.filter((finding) => finding.state === state).length;
  const unfixed = count("not_fixed");
  if (unfixed > 0) return `${unfixed} ${goalDone ? "not recorded as fixed" : "to fix"}`;
  if (count("fixed") > 0) return `${count("fixed")} fixed`;
  const checks = phaseChecks(phase);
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

const DID: Partial<Record<GoalPhaseKind, string>> = {
  implementation: "worked on it",
  review: "reviewed it",
  test: "tried it",
  design: "worked on the design",
  research: "looked into it",
};

export function contributionLabel(
  { kind, state, turns }: Pick<GoalPhase["contributors"][number], "kind" | "state" | "turns">,
  waiting = false,
) {
  if (state === "running") return waiting ? "is waiting for you" : "is working";
  const did = `${DID[kind] ?? "worked"}${turns > 1 ? ` in ${turns} turns` : ""}`;
  return state === "stopped" ? `${did}, then stopped` : did;
}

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
