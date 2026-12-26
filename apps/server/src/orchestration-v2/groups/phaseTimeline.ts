import type {
  GoalDecisionId,
  GoalEarlierFinding,
  GoalEvidenceReport,
  GoalFinding,
  GoalPhase,
  GoalPhaseContributor,
  GoalPhaseKind,
  GoalPhaseResult,
  GoalPlan,
  GoalPlannedPhase,
  GoalResultFile,
  Group,
  MessageId,
  OrchestrationV2DelegateRole,
  RunId,
  ScopedThreadRef,
  ThreadQuestion,
} from "@weave/contracts";
import { GOAL_PHASE_LABEL } from "@weave/contracts";

/** One turn of a thread that helps with the goal. */
export interface PhaseRun {
  readonly id: RunId;
  readonly thread: ScopedThreadRef;
  readonly title: string;
  readonly subagent: boolean;
  readonly glyphSeed: number | null;
  readonly model: string | null;
  /** What the thread was started for; null for one the user talks to. */
  readonly role: OrchestrationV2DelegateRole | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly state: GoalPhaseContributor["state"];
  /** Its last message, once the turn ended. */
  readonly finalText: string | null;
}

export interface PhaseResult extends GoalPhaseResult {
  readonly runId: RunId | null;
  /** When the turn that reported it began. */
  readonly startedAt: string | null;
  /** About a completion that the goal had already been reopened from. */
  readonly outdated: boolean;
}

export interface PhaseAnswer {
  readonly thread: ScopedThreadRef;
  readonly question: ThreadQuestion;
}

const REPORT_CHARS = 600;
const MAX_REPORT_PICTURES = 8;
const PICTURE_PATTERN =
  /!\[([^\]\n]{0,200})\]\(<?((?:\/|[A-Za-z]:[\\/])[^)>\n]{1,1000}\.(?:png|jpe?g|gif|webp|avif))>?\)/gi;

const isLanding = (kind: GoalPhaseKind) =>
  kind === "landing" || kind === "release" || kind === "install";
const isChecking = (kind: GoalPhaseKind) => kind === "review" || kind === "test";

const fileName = (path: string) => path.split(/[\\/]/).at(-1)?.slice(0, 255) || "Picture";

/** Pictures a message shows from the agent's computer, as chat shows them too. */
function shownPictures(text: string): GoalResultFile[] {
  return [...text.matchAll(PICTURE_PATTERN)]
    .slice(0, MAX_REPORT_PICTURES)
    .map(([, alt, path]) => ({ name: alt?.trim() || fileName(path!), path: path! }));
}

/** The start of a message without its pictures, cut at a word. */
function reportStart(text: string) {
  const plain = text.replaceAll(PICTURE_PATTERN, "").trim();
  if (plain === "") return null;
  if (plain.length <= REPORT_CHARS) return { text: plain, partial: false };
  const start = plain.slice(0, REPORT_CHARS);
  return { text: `${start.slice(0, start.lastIndexOf(" ")).trimEnd()}…`, partial: true };
}

const threadKey = ({ environmentId, threadId }: ScopedThreadRef) => `${environmentId}:${threadId}`;
const time = (at: string) => Date.parse(at);

const sameWords = (text: string) => text.trim().replaceAll(/\s+/g, " ").toLowerCase();

/**
 * What a turn's report is about; a second one about the same replaces the first. Without a subject
 * it is the phase it names, and the usual name of its kind says no more than no name. A subject and
 * a name in the same words are still two things.
 */
export const workOf = ({ kind, subject, name = "" }: GoalEvidenceReport, runId: RunId) => {
  const usual = sameWords(name) === sameWords(GOAL_PHASE_LABEL[kind]);
  const about =
    subject === undefined
      ? `name:${usual ? "" : sameWords(name)}`
      : `subject:${sameWords(subject)}`;
  return `${kind}:${runId}:${about}`;
};

/**
 * The results that hold. A correction replaces what it corrects, and a turn's second report on the
 * same work replaces its first. `replacedBy` leads from any other result to the one that holds.
 */
export function standingResults(results: readonly PhaseResult[]) {
  const sorted = results.toSorted((a, b) => a.sequence - b.sequence);
  const replacedBy = new Map<number, number>();
  const lastOfRun = new Map<string, number>();
  for (const { sequence, runId, completion, report } of sorted) {
    if (report.correctsSequence !== undefined) replacedBy.set(report.correctsSequence, sequence);
    if (completion || runId === null) continue;
    const work = workOf(report, runId);
    const earlier = lastOfRun.get(work);
    if (earlier !== undefined) replacedBy.set(earlier, sequence);
    lastOfRun.set(work, sequence);
  }
  return {
    results: sorted.filter(({ sequence }) => !replacedBy.has(sequence)),
    replacedBy,
  };
}

/** What makes a planned phase and a result the same. */
export const planKey = ({ kind, name }: Pick<GoalPlannedPhase, "kind" | "name">) =>
  `${kind}:${sameWords(name)}`;

/**
 * What of a plan has no result yet. A phase leaves it only by a standing result of its kind and name
 * that was first reported after the plan was made. A check that failed did take place, but any other
 * work that failed or is partly done is still ahead. A skipped phase shows as skipped in the timeline.
 */
export function stillPlanned(plan: GoalPlan, results: readonly PhaseResult[]) {
  const { results: standing, replacedBy } = standingResults(results);
  const before = new Set<number>();
  for (const { sequence, at } of results) {
    if (time(at) >= time(plan.at)) continue;
    // Its correction is still about work from before the plan.
    for (let next: number | undefined = sequence; next !== undefined; next = replacedBy.get(next))
      before.add(next);
  }
  const settled = new Set(
    standing.flatMap((result) => {
      const { kind, name, result: outcome } = result.report;
      const settles =
        outcome === "skipped" ||
        (outcome === "failed" && isChecking(kind)) ||
        (outcome !== "partial" && succeeded(result));
      return settles && !result.outdated && !before.has(result.sequence)
        ? [planKey({ kind, name: name ?? GOAL_PHASE_LABEL[kind] })]
        : [];
    }),
  );
  return plan.phases.filter((phase) => !settled.has(planKey(phase)));
}

interface NumberedFinding {
  readonly number: number;
  finding: GoalFinding;
  readonly raisedBy: number;
  /** The result that gave it its state, when a later one did. */
  settledBy: number | null;
  /** The review or test that said the last fix holds. */
  checkedBy: number | null;
  /** When its last fix was reported. A turn that began before cannot have seen it. */
  fixedAt: string | null;
  /** Every reviewer's word on it that counts. */
  readonly said: { readonly by: number; readonly state: "not_fixed" | "fixed" }[];
  /** Whether anything was left to do, from each result on that changed it. */
  readonly open: { readonly from: number; readonly open: boolean }[];
}

/**
 * A goal's findings by their stored number, each as the last result that holds left it. One raised
 * by a result that was replaced keeps its number but none of that result's marks. A late report on
 * a completion moves nothing in a goal that was reopened since.
 */
export function numberedFindings(results: readonly PhaseResult[]) {
  const findings = new Map<number, NumberedFinding>();
  const { replacedBy } = standingResults(results);
  for (const result of results.toSorted((a, b) => a.sequence - b.sequence)) {
    const { sequence, at, startedAt, outdated, report } = result;
    const holds = !replacedBy.has(sequence);
    for (const { finding: number, state, reason } of holds && !outdated
      ? (report.fixes ?? [])
      : []) {
      const known = findings.get(number);
      if (!known) continue;
      const checked = report.rechecked?.includes(number) === true;
      const { fixedAt } = known;
      if (
        checked &&
        state === "fixed" &&
        (startedAt === null || (fixedAt !== null && time(startedAt) <= time(fixedAt)))
      )
        continue;
      const fixes = state === "fixed" && !isChecking(report.kind);
      if (known.finding.state !== state || fixes) {
        known.finding = { text: known.finding.text, state };
        known.settledBy = sequence;
        known.checkedBy = null;
      }
      if (fixes) known.fixedAt = at;
      if (reason) known.finding = { ...known.finding, reason };
      if (checked && state !== "left_out") known.said.push({ by: sequence, state });
      if (checked && state === "fixed") known.checkedBy = sequence;
      known.open.push({
        from: sequence,
        open: state === "not_fixed" || (state === "fixed" && known.checkedBy === null),
      });
    }
    for (const { number, ...finding } of report.findings ?? [])
      if (number !== undefined) {
        const raised = holds ? finding : { text: finding.text, state: "not_fixed" as const };
        findings.set(number, {
          number,
          finding: raised,
          raisedBy: sequence,
          settledBy: null,
          checkedBy: null,
          fixedAt: null,
          said: [],
          open: [{ from: sequence, open: raised.state === "not_fixed" }],
        });
      }
  }
  return [...findings.values()].toSorted((a, b) => a.number - b.number);
}

/**
 * Notes which earlier findings a review or test spoke about, so that a reader can tell a fix that
 * was checked again from one that only its own agent claims.
 */
export function withRechecks({
  rechecked: _sent,
  ...report
}: GoalEvidenceReport): GoalEvidenceReport {
  return isChecking(report.kind)
    ? {
        ...report,
        rechecked: (report.fixes ?? []).flatMap(({ finding, state }) =>
          state === "left_out" ? [] : [finding],
        ),
      }
    : report;
}

/**
 * Gives a report's findings their numbers. One that its own earlier version already listed keeps
 * the number it had; every other one gets the next that the goal has never used.
 */
export function withFindingNumbers(
  report: GoalEvidenceReport,
  replaced: readonly PhaseResult[],
  highest: number,
): GoalEvidenceReport {
  if (!report.findings?.length) return report;
  const known = new Map(
    replaced.flatMap((result) =>
      (result.report.findings ?? []).flatMap(({ number, text }) =>
        number === undefined ? [] : [[sameWords(text), number] as const],
      ),
    ),
  );
  let next = highest;
  return {
    ...report,
    findings: report.findings.map((finding) => {
      const key = sameWords(finding.text);
      const number = known.get(key) ?? ++next;
      known.set(key, number);
      return { ...finding, number };
    }),
  };
}

/** What the agent that works on the goal next should know: findings, and evidence by its name. */
export function openFindings(results: readonly PhaseResult[]) {
  const findings = numberedFindings(results);
  const named = (wanted: (finding: NumberedFinding) => boolean) =>
    findings.filter(wanted).map(({ number, finding }) => ({ number, text: finding.text }));
  const subjects = new Map<string, string>();
  for (const { report } of standingResults(results).results.toReversed()) {
    const { subject } = report;
    if (subject !== undefined && !subjects.has(sameWords(subject)))
      subjects.set(sameWords(subject), subject);
  }
  return {
    unfixed: named(({ finding }) => finding.state === "not_fixed"),
    /** Only their fixers say that these are fixed. */
    unchecked: named(
      ({ finding, settledBy, checkedBy }) =>
        finding.state === "fixed" && settledBy !== null && checkedBy === null,
    ),
    subjects: [...subjects.values()],
  };
}

const STAGES = [
  ["implementation", "built"],
  ["landing", "landed"],
  ["release", "released"],
  ["install", "installed"],
] as const;

/** Whether a result says its work is there. A turn's delivery counts only when it says it worked. */
export const succeeded = ({ completion, report: { kind, result } }: PhaseResult) =>
  result === "passed" ||
  result === "partial" ||
  (result === undefined && (completion || !isLanding(kind)));

/** How far a goal's work is by what was recorded, for a reader who must not take a wish for it. */
export function recordedStages(goal: Pick<Group, "checks">, results: readonly PhaseResult[]) {
  const checked = (goal.checks ?? []).filter(
    ({ withdrawn, status }) => !withdrawn && status === "passed",
  );
  const standing = standingResults(results).results;
  const stages = STAGES.map(([kind, word]) => {
    const last = standing.findLast(({ report }) => report.kind === kind);
    const reported = last !== undefined && succeeded(last) ? last.report : undefined;
    const done = reported ?? checked.findLast((check) => check.kind === kind);
    return { word, done, partly: reported?.result === "partial" };
  });
  const yes = stages.flatMap(({ word, done, partly }) =>
    done
      ? [
          `${partly ? "partly " : ""}${word}${done.revision ? ` (${done.revision.slice(0, 40)})` : ""}`,
        ]
      : [],
  );
  const no = stages.flatMap(({ word, done }) => (done ? [] : [word]));
  return [
    `Recorded so far: ${yes.join(", ") || "nothing"}.`,
    no.length > 0 ? `Not recorded: ${no.join(", ")}.` : "",
  ]
    .filter((part) => part !== "")
    .join(" ");
}

interface Stretch {
  readonly id: string;
  /** Given by its agent. Work under another name is another phase, even of the same kind. */
  name?: string | undefined;
  kind: GoalPhaseKind;
  readonly startedAt: string;
  readonly runs: PhaseRun[];
  readonly results: PhaseResult[];
  readonly answer: GoalPhase["answer"];
  /** The turn that reported a delivery, which shows apart from the work of that turn. */
  readonly reporter?: PhaseRun | undefined;
}

const endOf = ({ runs, startedAt }: Stretch) =>
  runs.some(({ endedAt }) => endedAt === null)
    ? null
    : runs.reduce((end, run) => (time(run.endedAt!) > time(end) ? run.endedAt! : end), startedAt);

const overlaps = (stretch: Stretch, startedAt: string) => {
  const end = endOf(stretch);
  return end === null || time(end) > time(startedAt);
};

/**
 * The stretch a run continues: the same thread's last one of its kind when nothing but work of that
 * kind began since, or a check of any kind that is still under way when another check starts.
 */
function continued(stretches: readonly Stretch[], run: Stretch) {
  const key = threadKey(run.runs[0]!.thread);
  const fits = ({ name }: Stretch) =>
    name === undefined || run.name === undefined || name === run.name;
  if (isChecking(run.kind)) {
    const other = stretches.findLast(
      (stretch) => isChecking(stretch.kind) && overlaps(stretch, run.startedAt) && fits(stretch),
    );
    if (other) return other;
  }
  for (const stretch of stretches.toReversed()) {
    if (stretch.kind !== run.kind) return undefined;
    if (stretch.runs.some(({ thread }) => threadKey(thread) === key))
      return fits(stretch) ? stretch : undefined;
  }
  return undefined;
}

function contributors(
  { runs, results, kind, reporter }: Stretch,
  build: PhaseResult | undefined,
): GoalPhaseContributor[] {
  if (reporter)
    return [
      {
        thread: reporter.thread,
        title: reporter.title,
        subagent: reporter.subagent,
        glyphSeed: reporter.glyphSeed,
        model: reporter.model,
        kind,
        state: "finished",
        turns: 1,
        // The time went into the work, which its own phase counts.
        workedMs: 0,
        report: null,
        files: [],
      },
    ];
  return [...new Set(runs.map(({ thread }) => threadKey(thread)))].map((key) => {
    const own = runs.filter(({ thread }) => threadKey(thread) === key);
    const last = own.at(-1)!;
    const texts = own.flatMap(({ finalText }) => finalText ?? []);
    return {
      thread: last.thread,
      title: last.title,
      subagent: last.subagent,
      glyphSeed: last.glyphSeed,
      model: last.model,
      kind:
        results.findLast(({ thread }) => thread !== null && threadKey(thread) === key)?.report
          .kind ??
        last.role ??
        kind,
      state: own.find(({ endedAt }) => endedAt === null)?.state ?? last.state,
      turns: own.length,
      workedMs: own.reduce(
        (total, { startedAt, endedAt }) =>
          total + (endedAt === null ? 0 : Math.max(0, time(endedAt) - time(startedAt))),
        0,
      ),
      report: last.finalText === null ? null : reportStart(last.finalText),
      files: texts.flatMap(shownPictures).slice(-MAX_REPORT_PICTURES),
      ...(build &&
      own.every(
        ({ id, endedAt }) =>
          id !== build.runId && endedAt !== null && time(endedAt) < time(build.at),
      )
        ? { beforeBuild: true }
        : {}),
    };
  });
}

const optionLabels = ({ options, answer }: ThreadQuestion) =>
  options.filter(({ id }) => answer?.chosenOptionIds.includes(id)).map(({ label }) => label);

/** The phase of a decision that no answer already shows. */
export const decisionPhaseId = (id: GoalDecisionId) => `decision:${id}`;

/** What the user said: answers to the goal's questions, and decisions of theirs without one. */
function userStretches(goal: Group, answers: readonly PhaseAnswer[]): Stretch[] {
  const said = answers.flatMap(({ thread, question }): Stretch[] => {
    const at = question.answer?.submittedAt ?? question.closedAt;
    // A replaced question keeps its answer, but the one that replaced it says what holds.
    if (question.state !== "answered" || question.answer === null || at === null) return [];
    const text = [...optionLabels(question), question.answer.notes.trim()]
      .filter((part) => part !== "")
      .join("\n");
    if (text === "") return [];
    return [
      {
        id: `answer:${threadKey(thread)}:${question.id}`,
        kind: "you",
        startedAt: at,
        runs: [],
        results: [],
        answer: {
          question: question.prompt,
          text,
          thread,
          messageId: question.sentInMessageId ?? question.settledFromMessageId ?? null,
          reportedByAgent: question.answeredBy !== "user",
        },
      },
    ];
  });
  const answered = new Set(said.map(({ id }) => id));
  const messages = new Set<MessageId>(said.flatMap(({ answer }) => answer?.messageId ?? []));
  const decided = (goal.decisions ?? []).flatMap((decision): Stretch[] => {
    const { source, id, choice, recordedAt } = decision;
    if (decision.withdrawn || decision.decidedBy !== "user") return [];
    if (source?.questionRef && answered.has(`answer:${threadKey(source)}:${source.questionRef}`))
      return [];
    if (source?.messageId && messages.has(source.messageId)) return [];
    return [
      {
        id: decisionPhaseId(id),
        kind: "you",
        startedAt: recordedAt,
        runs: [],
        results: [],
        answer: {
          question: null,
          text: choice,
          thread: source
            ? { environmentId: source.environmentId, threadId: source.threadId }
            : null,
          messageId: source?.messageId ?? null,
          reportedByAgent: decision.recordedBy.kind !== "user",
        },
      },
    ];
  });
  return [...said, ...decided];
}

/** Landings recorded as checks, which reports of the same version make redundant. */
function landedChecks(goal: Group, reported: readonly PhaseResult[]): PhaseResult[] {
  const versions = new Set(
    reported.flatMap(({ report }) =>
      report.kind === "landing" && report.revision ? [report.revision] : [],
    ),
  );
  return (goal.checks ?? []).flatMap((check): PhaseResult[] =>
    check.withdrawn ||
    check.kind !== "landing" ||
    (check.status !== "passed" && check.status !== "failed") ||
    (check.revision !== undefined && versions.has(check.revision))
      ? []
      : [
          {
            sequence: 0,
            completion: false,
            at: check.recordedAt,
            runId: null,
            startedAt: null,
            outdated: false,
            thread:
              check.recordedBy.kind === "thread"
                ? {
                    environmentId: check.recordedBy.environmentId,
                    threadId: check.recordedBy.threadId,
                  }
                : null,
            report: {
              kind: "landing",
              summary: check.summary ? `${check.title}\n${check.summary}` : check.title,
              result: check.status,
              ...(check.revision === undefined ? {} : { revision: check.revision }),
              ...(check.url === undefined ? {} : { url: check.url }),
            },
          },
        ],
  );
}

const MAX_EARLIER_FINDINGS = 40;

/**
 * What earlier phases found, as a review met it: every finding that the review spoke about, and
 * those nobody had settled for good when it reported. What came of one later is told apart.
 * Undefined where no reviewer was asked about them.
 */
function earlierFindings(
  { id, results }: Stretch,
  findings: readonly NumberedFinding[],
  phaseOf: (sequence: number) => string | undefined,
): GoalPhase["fromEarlier"] {
  const asked = results.filter(({ report }) => report.rechecked !== undefined);
  if (asked.length === 0) return undefined;
  const first = asked[0]!.sequence;
  const last = asked.at(-1)!.sequence;
  const spoken = new Set(asked.flatMap(({ report }) => report.rechecked ?? []));
  const here = new Set(asked.map(({ sequence }) => sequence));
  const met = findings.filter(
    ({ number, raisedBy, open }) =>
      raisedBy < last &&
      phaseOf(raisedBy) !== id &&
      (spoken.has(number) || (open.findLast(({ from }) => from < first) ?? open[0]!).open),
  );
  const isLater = ({ settledBy }: NumberedFinding) => settledBy !== null && settledBy > last;
  const fixed = met.filter(({ finding }) => finding.state === "fixed");
  const fixedSince = fixed.filter(isLater).length;
  const rank = ({ number, finding }: NumberedFinding) =>
    spoken.has(number) ? 0 : finding.state === "not_fixed" ? 1 : 2;
  return {
    fixed: fixed.length - fixedSince,
    fixedSince,
    notFixed: met.filter(({ finding }) => finding.state === "not_fixed").length,
    findings: met
      .toSorted((a, b) => rank(a) - rank(b) || a.number - b.number)
      .slice(0, MAX_EARLIER_FINDINGS)
      .map((met): GoalEarlierFinding => {
        const { number, finding, settledBy, checkedBy } = met;
        const said = met.said.findLast(({ by }) => here.has(by));
        const checked = checkedBy === null ? undefined : phaseOf(checkedBy);
        return {
          ...finding,
          number,
          settledBy: settledBy === null ? null : (phaseOf(settledBy) ?? null),
          ...(checked === undefined ? {} : { checkedBy: checked }),
          later: isLater(met),
          ...(said === undefined ? {} : { said: said.state }),
        };
      }),
  };
}

/** For each result a newer one on the same subject, the first to come after it. */
function newerOnSubject(results: readonly PhaseResult[]) {
  const newer = new Map<number, PhaseResult>();
  const last = new Map<string, PhaseResult>();
  for (const result of results) {
    if (result.report.subject === undefined) continue;
    const subject = sameWords(result.report.subject);
    const older = last.get(subject);
    // A late word on a finished version is no newer evidence than what the goal has gathered since.
    if (older && result.outdated) continue;
    if (older) newer.set(older.sequence, result);
    last.set(subject, result);
  }
  return newer;
}

/** The last build an agent reported that may have changed something. */
const latestBuild = (standing: readonly PhaseResult[]) =>
  standing.findLast(
    ({ outdated, report: { kind, result } }) =>
      kind === "implementation" && !outdated && result !== "failed" && result !== "skipped",
  );

/**
 * A goal's phases, newest first, from its threads' turns, what those reported, and what the user
 * answered. An agent's own report names a phase; without one the thread's role does, and the phase
 * claims no result.
 */
export function goalPhases(input: {
  readonly goal: Group;
  readonly runs: readonly PhaseRun[];
  readonly results: readonly PhaseResult[];
  readonly answers: readonly PhaseAnswer[];
}): GoalPhase[] {
  const { results, replacedBy } = standingResults(input.results);
  const byRun = Map.groupBy(results, ({ runId }) => runId);
  const alone: { result: PhaseResult; reporter?: PhaseRun }[] = landedChecks(
    input.goal,
    results,
  ).map((result) => ({ result }));
  const work = input.runs.flatMap((run): Stretch[] => {
    const reported = byRun.get(run.id) ?? [];
    byRun.delete(run.id);
    const landings = reported.filter(({ report }) => isLanding(report.kind));
    const own = reported.filter(({ report }) => !isLanding(report.kind));
    alone.push(...landings.map((result) => ({ result, reporter: run })));
    if (own.length === 0 && landings.length > 0 && run.role === null && run.endedAt !== null)
      return [];
    return [
      {
        id: run.id,
        name: own.at(-1)?.report.name,
        kind: own.at(-1)?.report.kind ?? run.role ?? "other",
        startedAt: run.startedAt,
        runs: [run],
        results: own,
        answer: null,
      },
    ];
  });
  alone.push(...[...byRun.values()].flat().map((result) => ({ result })));

  const stretches: Stretch[] = [];
  for (const next of [
    ...work,
    ...userStretches(input.goal, input.answers),
    ...alone.map(({ result, reporter }): Stretch => ({
      id: `result:${result.sequence}:${result.at}`,
      kind: result.report.kind,
      startedAt: result.at,
      runs: [],
      results: [result],
      answer: null,
      reporter,
    })),
  ].sort((a, b) => time(a.startedAt) - time(b.startedAt))) {
    const previous = next.runs.length > 0 ? continued(stretches, next) : undefined;
    if (!previous) {
      stretches.push(next);
      continue;
    }
    previous.runs.push(...next.runs);
    previous.results.push(...next.results);
    previous.name ??= next.name;
    if (next.kind === "review") previous.kind = "review";
  }
  // Turns that overlap may report in another order than they began, and the last report holds.
  for (const { results: own } of stretches) own.sort((a, b) => a.sequence - b.sequence);
  const phaseBySequence = new Map(
    stretches.flatMap(({ id, results: own }) => own.map(({ sequence }) => [sequence, id] as const)),
  );
  const phaseOf = (sequence: number) => {
    let at = sequence;
    for (let next = replacedBy.get(at); next !== undefined; next = replacedBy.get(at)) at = next;
    return phaseBySequence.get(at);
  };
  const numbered = numberedFindings(input.results);
  const findings = Map.groupBy(numbered, ({ raisedBy }) => phaseOf(raisedBy));
  const bySequence = new Map(input.results.map((result) => [result.sequence, result]));
  const corrected = Map.groupBy(
    [...replacedBy].flatMap(([sequence, by]) => {
      const result = bySequence.get(sequence);
      return result ? [{ result, by: bySequence.get(by)! }] : [];
    }),
    ({ result }) => phaseOf(result.sequence),
  );
  const newer = newerOnSubject(results);
  const build = latestBuild(results);
  const shown = (
    { runId, startedAt: _startedAt, outdated: _outdated, ...result }: PhaseResult,
    by?: PhaseResult,
    corrected?: "by_itself" | "by_another",
  ): GoalPhaseResult => ({
    ...result,
    ...(by === undefined
      ? {}
      : {
          replaced: {
            at: by.at,
            ...(corrected === undefined ? {} : { corrected }),
            ...(by.report.result === undefined ? {} : { result: by.report.result }),
          },
        }),
    ...(build &&
    result.report.subject === undefined &&
    runId !== build.runId &&
    time(result.at) < time(build.at)
      ? { beforeBuild: true }
      : {}),
  });
  const corrector = (result: PhaseResult, by: PhaseResult) =>
    result.thread && by.thread && threadKey(result.thread) === threadKey(by.thread)
      ? "by_itself"
      : "by_another";
  return stretches.toReversed().map((stretch): GoalPhase => {
    const fromEarlier = earlierFindings(stretch, numbered, phaseOf);
    const before = corrected.get(stretch.id);
    return {
      id: stretch.id,
      kind: stretch.kind,
      startedAt: stretch.startedAt,
      endedAt: endOf(stretch),
      contributors: contributors(stretch, build),
      results: stretch.results.map((result) => shown(result, newer.get(result.sequence))),
      findings: (findings.get(stretch.id) ?? []).map(
        ({ number, finding, settledBy, checkedBy }) => {
          const by = settledBy === null ? undefined : phaseOf(settledBy);
          const checked = checkedBy === null ? undefined : phaseOf(checkedBy);
          return {
            ...finding,
            number,
            settledBy: by === stretch.id ? null : (by ?? null),
            ...(checked === undefined ? {} : { checkedBy: checked }),
          };
        },
      ),
      ...(fromEarlier === undefined ? {} : { fromEarlier }),
      ...(before === undefined
        ? {}
        : { corrected: before.map(({ result, by }) => shown(result, by, corrector(result, by))) }),
      answer: stretch.answer,
    };
  });
}
