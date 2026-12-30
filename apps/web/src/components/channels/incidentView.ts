import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  type Channel,
  type ChannelBanner,
  type ChannelIncident,
  type IncidentAuthor,
  type EnvironmentId,
  type ScopedThreadRef,
  ThreadId,
} from "@weave/contracts";
import { hasBanner, isChannelMuted } from "@weave/shared/channelMute";
import { plainLine } from "@weave/shared/feedSender";

/** One incident as its banner shows it. */
export interface IncidentView {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly state: "ongoing" | "recovered";
  /** Such as "Failing for 4 min". */
  readonly duration: string;
  /** How long it has been open, such as "4 min"; empty when unknown. */
  readonly age: string;
  readonly updated: string;
  /** Who wrote the title and summary, such as "a script on this computer". */
  readonly author: string;
  /** Who said that it is over; null while it is open. */
  readonly endedBy: string | null;
  readonly worker: {
    readonly thread: ScopedThreadRef;
    readonly name: string;
    /** From the thread's own state, never from what a message claims. Null until that is loaded. */
    readonly working: boolean | null;
  } | null;
  /** What the user has to do; null when nothing is needed. */
  readonly need: string | null;
  /** Who asked for that, where it is another than the author. */
  readonly needBy: string | null;
  /** Both set by the feed. */
  readonly color: "red" | "neutral";
  readonly size: "large" | "compact";
}

/** An incident in line for the banner, with where it opens and when it was last loud. */
export interface StandingIncident {
  readonly view: IncidentView;
  readonly channelKey: string;
  readonly postId: number | null;
  readonly highPriority: boolean;
  /** Set once it ended, for how long this device goes on showing it. */
  readonly endedAt: string | null;
  /** Hiding the banner holds until this grows: the user is newly needed, or things got worse. */
  readonly loudMark: string;
  /** Its alert was acknowledged, dismissed or snoozed in the feed since it was last loud. */
  readonly seen: boolean;
}

/** The threads that took incidents on, by scoped thread key. */
export type IncidentWorkers = ReadonlyMap<string, WorkerThread>;

export interface WorkerThread {
  /** Null until its computer's threads are loaded. */
  readonly title: string | null;
  readonly working: boolean | null;
  /** When its last turn ended. */
  readonly stoppedAt: string | null;
}

const QUIET: ChannelBanner = { size: "compact", color: "neutral", priority: "normal" };
/** How long a banner says that an incident is over, from when someone at this device could see it. */
const OVER_SHOWN_MS = 60 * 60 * 1000;
/** Then it is no news any more, even where nobody saw it. */
const OVER_KEPT_MS = 24 * 60 * 60 * 1000;
const MINUTE = 60_000;

function span(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / MINUTE));
  if (minutes === 0) return "under 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day" : `${days} days`;
}

const since = (at: string, now: number) => {
  const ms = now - Date.parse(at);
  return ms < MINUTE ? "just now" : `${span(ms)} ago`;
};

/** Names the author as such, because the rest of the banner speaks for the app itself. */
function nameOf(
  author: IncidentAuthor,
  agentThread: (threadId: string) => WorkerThread | undefined,
) {
  switch (author.kind) {
    case "user":
      return "you";
    case "agent": {
      const thread = agentThread(author.threadId);
      return `the agent of “${titleOf(thread) ?? "another thread"}”`;
    }
    case "program":
      return author.name === null ? "a script on this computer" : `the program “${author.name}”`;
  }
}

/** An agent can name its own thread, so the name follows the rules for texts of others. */
const titleOf = (thread: WorkerThread | undefined) =>
  thread === undefined || thread.title === null
    ? null
    : plainLine(thread.title) || "Untitled thread";

const later = (left: string, right: string | null) =>
  right !== null && Date.parse(right) > Date.parse(left) ? right : left;

export function standing(
  incident: ChannelIncident,
  { channel, environmentId, key }: ChannelOfMachine,
  workers: IncidentWorkers,
  now: number,
): StandingIncident {
  const { color, size, priority } = channel.settings.banner ?? QUIET;
  const refOf = (threadId: string) => scopeThreadRef(environmentId, ThreadId.make(threadId));
  const threadOf = (threadId: string) => workers.get(scopedThreadKey(refOf(threadId)));
  const thread = incident.workerThreadId === null ? null : refOf(incident.workerThreadId);
  const worker = incident.workerThreadId === null ? undefined : threadOf(incident.workerThreadId);
  const over = incident.endedAt !== null;
  // A thread that is gone works on nothing; one that is not loaded yet may.
  const working = worker === undefined ? false : worker.working;
  const stopped = !over && thread !== null && working === false;
  const need = over
    ? null
    : (incident.need ??
      (stopped
        ? "Continue the thread, or look at it yourself"
        : thread === null && color === "red"
          ? "Look at it or ask an agent"
          : null));
  const author = nameOf(incident.saidBy, threadOf);
  const endedBy = !over
    ? null
    : incident.endedBy === null
      ? author
      : nameOf(incident.endedBy, threadOf);
  const needBy = incident.needBy === null || over ? null : nameOf(incident.needBy, threadOf);
  const loudMark = stopped ? later(incident.loudAt, worker?.stoppedAt ?? null) : incident.loudAt;
  return {
    view: {
      id: `${key}:${incident.id}`,
      title: incident.title,
      summary: incident.summary,
      state: over ? "recovered" : "ongoing",
      duration: over
        ? `Failed for ${span(Date.parse(incident.endedAt) - Date.parse(incident.openedAt))}`
        : `Failing for ${span(now - Date.parse(incident.openedAt))}`,
      age: span(now - Date.parse(incident.openedAt)),
      updated: over
        ? `recovered ${since(incident.endedAt, now)}, reported by ${endedBy}`
        : `updated ${since(incident.updatedAt, now)} by ${author}`,
      author,
      endedBy,
      worker:
        thread === null
          ? null
          : {
              thread,
              name: titleOf(worker) ?? "An agent",
              working,
            },
      need,
      needBy: needBy === author ? null : needBy,
      color,
      size: size === "compact" ? "compact" : "large",
    },
    channelKey: key,
    postId: incident.postId,
    highPriority: priority === "high",
    endedAt: incident.endedAt,
    loudMark,
    // Ending an incident marks its alert as read, so only what the user saw before that counts.
    seen:
      incident.seenAt !== null &&
      incident.seenAt !== incident.endedAt &&
      later(incident.seenAt, loudMark) === incident.seenAt,
  };
}

export interface ChannelOfMachine {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly channel: Channel;
}

/** An older server knows no incidents, so its urgent alerts keep the line they had. */
function fromOlderServer({ channel, key }: ChannelOfMachine): StandingIncident | null {
  const urgent = channel.unacknowledgedAlerts?.urgent ?? 0;
  if (channel.settings.banner !== undefined || !channel.settings.raiseBell || urgent === 0)
    return null;
  return {
    view: {
      // Another count is another line, so one put away comes back when it changes.
      id: `${key}:urgent:${urgent}`,
      title: `${urgent === 1 ? "1 urgent alert needs" : `${urgent} urgent alerts need`} acknowledgment`,
      summary: "",
      state: "ongoing",
      duration: "",
      age: "",
      updated: "",
      author: "",
      endedBy: null,
      worker: null,
      need: null,
      needBy: null,
      color: "red",
      size: "compact",
    },
    channelKey: key,
    postId: null,
    highPriority: true,
    endedAt: null,
    loudMark: "",
    seen: false,
  };
}

/** When it last made news: for one that is over, that is its end. */
const lastNews = ({ endedAt, loudMark }: StandingIncident) => endedAt ?? loudMark;

const rank = ({ view, highPriority }: StandingIncident) =>
  (view.state === "ongoing" ? 4 : 0) + (highPriority ? 2 : 0) + (view.need === null ? 0 : 1);

/**
 * Every incident a banner may show, the one to show first: open before over, then by the feed's
 * priority, then those that need the user, then the latest news. A feed whose banner is off shows
 * none. A muted one still shows what is open, because muting must not hide that something is wrong.
 */
export function standingIncidents(
  channels: ReadonlyArray<ChannelOfMachine>,
  workers: IncidentWorkers,
  now: number,
): ReadonlyArray<StandingIncident> {
  return channels
    .flatMap((entry): ReadonlyArray<StandingIncident> => {
      const { channel } = entry;
      const muted = isChannelMuted(channel);
      const older = fromOlderServer(entry);
      // Its banner has no setting of its own, so muting is the only way to turn it off.
      if (older !== null) return muted ? [] : [older];
      if (!hasBanner(channel)) return [];
      return (channel.incidents ?? [])
        .filter(
          ({ endedAt }) => endedAt === null || (!muted && now - Date.parse(endedAt) < OVER_KEPT_MS),
        )
        .map((incident) => standing(incident, entry, workers, now));
    })
    .toSorted(
      (left, right) => rank(right) - rank(left) || lastNews(right).localeCompare(lastNews(left)),
    );
}

/** How many more incidents are open than the machines had room to send. */
export const incidentsLeftOut = (channels: ReadonlyArray<ChannelOfMachine>) =>
  channels.reduce(
    (sum, { channel }) => sum + (hasBanner(channel) ? (channel.incidentsLeftOut ?? 0) : 0),
    0,
  );

/** Whether this device has said for long enough that the incident is over. */
export const isOldNews = (
  { view, endedAt }: Pick<StandingIncident, "view" | "endedAt">,
  firstSeen: Readonly<Record<string, number>>,
  now: number,
) => endedAt !== null && now - (firstSeen[view.id] ?? now) >= OVER_SHOWN_MS;

/** Whether the user put this incident's banner away and nothing has made it loud since. */
export const isPutAway = (
  incident: Pick<StandingIncident, "view" | "loudMark" | "seen">,
  hidden: Readonly<Record<string, string>>,
) => {
  const mark = hidden[incident.view.id];
  return incident.seen || (mark !== undefined && mark >= incident.loudMark);
};
