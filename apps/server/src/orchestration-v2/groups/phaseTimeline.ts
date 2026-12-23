import type {
  GoalEvidenceReport,
  GoalFinding,
  GoalPhase,
  GoalPhaseContributor,
  GoalPhaseKind,
  GoalPhaseResult,
  GoalResultFile,
  Group,
  MessageId,
  OrchestrationV2DelegateRole,
  RunId,
  ScopedThreadRef,
  ThreadQuestion,
} from "@weave/contracts";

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

/**
 * The results that hold. A correction replaces what it corrects, and a turn that reports the same
 * kind of work again replaces its earlier result. `replacedBy` leads from any other result to the
 * one that holds.
 */
function standingResults(results: readonly PhaseResult[]) {
  const sorted = results.toSorted((a, b) => a.sequence - b.sequence);
  const replacedBy = new Map<number, number>();
  const lastOfRun = new Map<string, number>();
  for (const { sequence, runId, completion, report } of sorted) {
    if (report.correctsSequence !== undefined) replacedBy.set(report.correctsSequence, sequence);
    if (completion || runId === null) continue;
    const work = `${report.kind}:${runId}`;
    const earlier = lastOfRun.get(work);
    if (earlier !== undefined) replacedBy.set(earlier, sequence);
    lastOfRun.set(work, sequence);
  }
  return {
    results: sorted.filter(({ sequence }) => !replacedBy.has(sequence)),
    replacedBy,
  };
}

/**
 * A goal's findings by their stored number, each as the last result that holds left it. One raised
 * by a result that was replaced keeps its number but none of that result's marks.
 */
export function numberedFindings(results: readonly PhaseResult[]) {
  const findings = new Map<
    number,
    { number: number; finding: GoalFinding; raisedBy: number; settledBy: number | null }
  >();
  const { replacedBy } = standingResults(results);
  for (const { sequence, report } of results.toSorted((a, b) => a.sequence - b.sequence)) {
    const holds = !replacedBy.has(sequence);
    for (const { finding: number, state, reason } of holds ? (report.fixes ?? []) : []) {
      const known = findings.get(number);
      if (!known) continue;
      known.finding = { text: known.finding.text, state, ...(reason ? { reason } : {}) };
      known.settledBy = sequence;
    }
    for (const { number, ...finding } of report.findings ?? [])
      if (number !== undefined)
        findings.set(number, {
          number,
          finding: holds ? finding : { text: finding.text, state: "not_fixed" },
          raisedBy: sequence,
          settledBy: null,
        });
  }
  return [...findings.values()].toSorted((a, b) => a.number - b.number);
}

const findingKey = (text: string) => text.trim().replaceAll(/\s+/g, " ").toLowerCase();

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
        number === undefined ? [] : [[findingKey(text), number] as const],
      ),
    ),
  );
  let next = highest;
  return {
    ...report,
    findings: report.findings.map((finding) => {
      const key = findingKey(finding.text);
      const number = known.get(key) ?? ++next;
      known.set(key, number);
      return { ...finding, number };
    }),
  };
}

/** Findings nobody has settled, for the agent that works on the goal next. */
export const unfixedFindings = (results: readonly PhaseResult[]) =>
  numberedFindings(results).flatMap(({ number, finding }) =>
    finding.state === "not_fixed" ? [{ number, text: finding.text }] : [],
  );

const STAGES = [
  ["implementation", "built"],
  ["landing", "landed"],
  ["release", "released"],
  ["install", "installed"],
] as const;

/** Whether a result says its work is there. A turn's delivery counts only when it says it worked. */
const succeeded = ({ completion, report: { kind, result } }: PhaseResult) =>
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

function contributors({ runs, results, kind }: Stretch): GoalPhaseContributor[] {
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
    };
  });
}

const optionLabels = ({ options, answer }: ThreadQuestion) =>
  options.filter(({ id }) => answer?.chosenOptionIds.includes(id)).map(({ label }) => label);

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
  const answered = new Set(
    answers.map(({ thread, question }) => `${threadKey(thread)}:${question.id}`),
  );
  const messages = new Set<MessageId>(said.flatMap(({ answer }) => answer?.messageId ?? []));
  const decided = (goal.decisions ?? []).flatMap((decision): Stretch[] => {
    const { source, id, choice, recordedAt } = decision;
    if (decision.withdrawn || decision.decidedBy !== "user") return [];
    if (source?.questionRef && answered.has(`${threadKey(source)}:${source.questionRef}`))
      return [];
    if (source?.messageId && messages.has(source.messageId)) return [];
    return [
      {
        id: `decision:${id}`,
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
  const alone: PhaseResult[] = landedChecks(input.goal, results);
  const work = input.runs.flatMap((run): Stretch[] => {
    const reported = byRun.get(run.id) ?? [];
    byRun.delete(run.id);
    const landings = reported.filter(({ report }) => isLanding(report.kind));
    const own = reported.filter(({ report }) => !isLanding(report.kind));
    alone.push(...landings);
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
  alone.push(...[...byRun.values()].flat());

  const stretches: Stretch[] = [];
  for (const next of [
    ...work,
    ...userStretches(input.goal, input.answers),
    ...alone.map((result): Stretch => ({
      id: `result:${result.sequence}:${result.at}`,
      kind: result.report.kind,
      startedAt: result.at,
      runs: [],
      results: [result],
      answer: null,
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
  const phaseBySequence = new Map(
    stretches.flatMap(({ id, results: own }) => own.map(({ sequence }) => [sequence, id] as const)),
  );
  const phaseOf = (sequence: number) => {
    let at = sequence;
    for (let next = replacedBy.get(at); next !== undefined; next = replacedBy.get(at)) at = next;
    return phaseBySequence.get(at);
  };
  const findings = Map.groupBy(numberedFindings(input.results), ({ raisedBy }) =>
    phaseOf(raisedBy),
  );
  return stretches.toReversed().map((stretch) => ({
    id: stretch.id,
    kind: stretch.kind,
    startedAt: stretch.startedAt,
    endedAt: endOf(stretch),
    contributors: contributors(stretch),
    results: stretch.results.map(({ runId: _runId, ...result }) => result),
    findings: (findings.get(stretch.id) ?? []).map(({ number, finding, settledBy }) => {
      const by = settledBy === null ? undefined : phaseOf(settledBy);
      return { ...finding, number, settledBy: by === stretch.id ? null : (by ?? null) };
    }),
    answer: stretch.answer,
  }));
}
