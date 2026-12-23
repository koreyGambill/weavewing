import type { AssignmentState } from "./goalRuntime.ts";
import type { ThreadActivity } from "./threadActivity.ts";

/**
 * How a goal, or the thread working on it, stands. `open` means nobody is working on it now, and
 * `waiting` that an agent is on it but stopped until another thread or run is ready. `new reply` is a
 * thread's alone: its turn ended and the user has not opened it.
 */
export type WorkStatus =
  | "needs you"
  | "blocked"
  | "working"
  | "waiting"
  | "open"
  | "new reply"
  | "paused"
  | "done"
  | "dropped";

export type WorkStatusTone = "warning" | "error" | "info" | "success" | "quiet";

interface WorkStatusLook {
  readonly word: string;
  readonly tone: WorkStatusTone;
  /** Lines on a 24 by 24 grid, two wide. */
  readonly paths: readonly string[];
  /** A filled disc under the lines, which are then drawn in black. */
  readonly disc?: string;
}

const CIRCLE = "M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20";
const DASHES = [
  "M10.1 2.182a10 10 0 0 1 3.8 0",
  "M13.9 21.818a10 10 0 0 1-3.8 0",
  "M17.609 3.721a10 10 0 0 1 2.69 2.7",
  "M2.182 13.9a10 10 0 0 1 0-3.8",
  "M20.279 17.609a10 10 0 0 1-2.7 2.69",
  "M21.818 10.1a10 10 0 0 1 0 3.8",
  "M3.721 6.391a10 10 0 0 1 2.7-2.69",
  "M6.391 20.279a10 10 0 0 1-2.69-2.7",
];
/** A dot in the middle says an agent is on it. */
const AGENT_DOT = "M12 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2";

/** The one look of each status on every platform. Only `working` moves, by turning. */
export const WORK_STATUS: Record<WorkStatus, WorkStatusLook> = {
  "needs you": {
    word: "Needs you",
    tone: "warning",
    disc: CIRCLE,
    paths: ["M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3", "M12 17h.01"],
  },
  blocked: {
    word: "Blocked",
    tone: "error",
    paths: [
      "M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z",
      "M8 12h8",
    ],
  },
  working: {
    word: "Working",
    tone: "info",
    paths: ["M21.5 12a9.5 9.5 0 1 1-6.564-9.035", AGENT_DOT],
  },
  waiting: { word: "Waiting", tone: "quiet", paths: [...DASHES, AGENT_DOT] },
  open: { word: "Open", tone: "quiet", paths: DASHES },
  "new reply": {
    word: "New reply",
    tone: "success",
    disc: "M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8",
    paths: [],
  },
  paused: { word: "Paused", tone: "quiet", paths: [CIRCLE, "M10 15V9", "M14 15V9"] },
  done: { word: "Done", tone: "success", paths: [CIRCLE, "m9 12 2 2 4-4"] },
  dropped: { word: "Dropped", tone: "quiet", paths: [CIRCLE, "M9 15l6-6"] },
};

const OFFLINE = "its computer is offline";
/** Said of what a computer out of reach last reported. */
export const LAST_KNOWN = `Last known, ${OFFLINE}`;

/** Whether a mark shows how something last stood on a computer out of reach, so it is drawn quietly. */
export const isLastKnown = (status: WorkStatus | null, live: boolean) =>
  !live && (status === "blocked" || status === "paused");

/** A status in words. One from a computer out of reach says that it may have changed since. */
export function workStatusText(
  status: WorkStatus,
  live: boolean,
  text: string = WORK_STATUS[status].word,
) {
  if (live) return text;
  if (status === "open") return `State unknown, ${OFFLINE}`;
  return isLastKnown(status, live) ? `${text} (last known, ${OFFLINE})` : text;
}

/** Which status to show first where only a few fit. */
const URGENCY: readonly WorkStatus[] = [
  "needs you",
  "blocked",
  "working",
  "new reply",
  "waiting",
  "paused",
  "open",
  "done",
  "dropped",
];

/** Sorts by urgency; nothing to say comes last. */
export const workStatusRank = (status: WorkStatus | null) =>
  status === null ? URGENCY.length : URGENCY.indexOf(status);

/**
 * How a thread stands, from what it does and the open goals it works on. A blocked goal shows even
 * while its thread runs, unless the thread also has a goal it can get on with. Null says nothing
 * is going on that is worth a mark. A computer out of reach never asks for the user, as what it
 * asked may be answered by now.
 */
export function threadWorkStatus(thread: {
  readonly needsYou: boolean;
  readonly activity: ThreadActivity | undefined;
  /** Its last run ended and the user has not looked yet. */
  readonly finished: boolean;
  readonly goals: ReadonlyArray<{ readonly status: string | null }>;
  /** Whether its computer can be reached, so the rest describes now. */
  readonly live: boolean;
  /** False while nothing has said which goals it works on, as after a start without its computer. */
  readonly goalsKnown?: boolean | undefined;
}): WorkStatus | null {
  const { goals, activity, live, goalsKnown = true } = thread;
  const working = activity === "working";
  const halted = goals.filter(({ status }) => status === "blocked" || status === "paused");
  const blocked = goals.some(({ status }) => status === "blocked");
  if (thread.needsYou && live) return "needs you";
  if (blocked && (!working || halted.length === goals.length)) return "blocked";
  if (working) return "working";
  if (goals.length > 0 && halted.length === goals.length) return "paused";
  if (activity === "waiting") return "waiting";
  // Without its goals, a paused thread would read as one with news.
  if (thread.finished && (live || (goalsKnown && !thread.needsYou))) return "new reply";
  return activity === "unknown" || (!live && (thread.needsYou || thread.finished)) ? "open" : null;
}

/** The mark beside a goal's thread. A run that ended never reads as done, as its goal may not be. */
export function assignmentWorkStatus(state: AssignmentState): WorkStatus {
  switch (state) {
    case "needs approval":
    case "needs input":
      return "needs you";
    case "running":
    case "starting":
      return "working";
    case "queued":
    case "waiting":
      return "waiting";
    default:
      return "open";
  }
}
