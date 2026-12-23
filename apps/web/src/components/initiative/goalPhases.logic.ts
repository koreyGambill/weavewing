import type {
  GoalPhase,
  GoalPhaseKind,
  GoalPoint,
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

export type PhaseTone = "running" | "you" | "good" | "bad" | "quiet";

const isChecking = (kind: GoalPhaseKind) => kind === "review" || kind === "test";

/** The result that speaks for a phase: the last one about its own kind of work. */
const leadingResult = ({ kind, results }: GoalPhase) =>
  results.findLast(({ report }) => report.kind === kind) ?? results.at(-1);

/** Colour says how a phase ended only as far as that is known: a check without a verdict stays grey. */
export function phaseTone(phase: GoalPhase): PhaseTone {
  const { kind, endedAt, contributors } = phase;
  if (kind === "you") return "you";
  if (endedAt === null) return "running";
  const outcome = leadingResult(phase)?.report.result;
  if (outcome === "failed" || outcome === "partial") return "bad";
  if (outcome === "passed") return "good";
  if (outcome === "skipped" || isChecking(kind)) return "quiet";
  return contributors.at(-1)?.state === "stopped" ? "quiet" : "good";
}

/** A report's first line, and what it says after it. */
export function reportParts(summary: string) {
  const [headline = "", ...rest] = summary.trim().split("\n");
  return { headline: headline.trim(), detail: rest.join("\n").trim() };
}

/** What a phase achieved in one line. `claimed` marks an agent's own words. */
export function phaseHeadline(phase: GoalPhase) {
  const { contributors, answer } = phase;
  if (answer) return { text: `“${answer.text.split("\n")[0]}”`, claimed: true };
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

/** Each contributor's latest points: a later report of the same agent replaces its earlier one. */
export function phasePoints({ results }: GoalPhase): readonly GoalPoint[] {
  const latest = new Map<string, readonly GoalPoint[]>();
  for (const { thread, report } of results)
    if (report.points?.length) latest.set(thread?.threadId ?? "", report.points);
  const order = { open: 0, done: 1, left_out: 2 };
  return [...latest.values()].flat().sort((a, b) => order[a.state] - order[b.state]);
}

/** The short verdict beside a phase; null when nothing was reported. */
export function phaseVerdict(phase: GoalPhase) {
  const points = phasePoints(phase);
  const open = points.filter(({ state }) => state === "open").length;
  const done = points.filter(({ state }) => state === "done").length;
  if (open > 0) return `${open} ${isChecking(phase.kind) ? "to fix" : "open"}`;
  if (isChecking(phase.kind) && done > 0) return `${done} done`;
  const outcome = leadingResult(phase)?.report.result;
  if (outcome === "failed") return "Failed";
  if (outcome === "partial") return "Partly";
  return isChecking(phase.kind) && outcome === "passed" ? "Passed" : null;
}

export interface PhaseFile extends GoalResultFile {
  /** The thread that named it, through whose access a file that was not kept is read. */
  readonly thread: ScopedThreadRef;
}

const PICTURE = /\.(?:png|jpe?g|gif|webp|avif)$/i;
export const isPicture = ({ attachmentId, path, name }: GoalResultFile) =>
  attachmentId !== undefined || PICTURE.test(path ?? name);

/** Everything a phase shows or names, once each. A report's own files come before observed ones. */
export function phaseFiles({ results, contributors }: GoalPhase): readonly PhaseFile[] {
  const files = new Map<string, PhaseFile>();
  const add = (file: GoalResultFile, thread: ScopedThreadRef) => {
    const key = file.path ?? file.attachmentId ?? file.name;
    if (!files.has(key)) files.set(key, { ...file, thread });
  };
  for (const { report, thread } of results)
    if (thread) for (const file of report.files ?? []) add(file, thread);
  for (const { files: shown, thread } of contributors) for (const file of shown) add(file, thread);
  return [...files.values()];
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

export function contributionLabel({
  kind,
  state,
  turns,
}: Pick<GoalPhase["contributors"][number], "kind" | "state" | "turns">) {
  if (state === "running") return "is working";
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
