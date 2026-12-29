import type { Channel, ChannelIncident, EnvironmentId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { whatIsNeeded, whoIsOnIt } from "./IncidentBanner";
import {
  incidentsLeftOut,
  isOldNews,
  isPutAway,
  standingIncidents,
  type IncidentWorkers,
} from "./incidentView";

const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const environmentId = "here" as EnvironmentId;

const incident = (id: string, more: Partial<ChannelIncident> = {}): ChannelIncident => ({
  id,
  postId: 7 as ChannelIncident["postId"],
  title: `${id} failed`,
  summary: "",
  saidBy: { kind: "program", name: null },
  need: null,
  needBy: null,
  workerThreadId: null,
  openedAt: at(4),
  updatedAt: at(1),
  loudAt: at(4),
  seenAt: null,
  endedAt: null,
  endedBy: null,
  ...more,
});

const channel = (
  key: string,
  incidents: ReadonlyArray<ChannelIncident>,
  settings: Partial<Channel["settings"]> = {},
  more: Partial<Channel> = {},
) => ({
  key,
  environmentId,
  channel: {
    id: "00000000-0000-4000-8000-000000000001" as Channel["id"],
    slug: "alerts",
    name: "Alerts",
    kind: "alerts" as const,
    unreadHasIssues: false,
    unreadCount: 0,
    unacknowledgedCount: 0,
    latestPostAt: null,
    settings: {
      unreadDot: "bell-and-list" as const,
      notify: "every-post" as const,
      historyDays: 90,
      raiseBell: true,
      mustAcknowledge: true,
      banner: { size: "large", color: "red", priority: "high" } as const,
      ...settings,
    },
    incidents,
    ...more,
  },
});

const nobody: IncidentWorkers = new Map();
const helper = (working: boolean, stoppedAt: string | null = null): IncidentWorkers =>
  new Map([["here:helper", { title: "Night build", working, stoppedAt }]]);
const first = (...input: Parameters<typeof standingIncidents>) => standingIncidents(...input)[0]!;

it("says how long it fails, who is on it and what the user has to do", () => {
  const alone = first([channel("a", [incident("deploy")])], nobody, NOW);
  expect(alone.view).toMatchObject({
    state: "ongoing",
    duration: "Failing for 4 min",
    updated: "updated 1 min ago by a script on this computer",
    worker: null,
    need: "Look at it or ask an agent",
  });
  const taken = [channel("a", [incident("deploy", { workerThreadId: "helper" })])];
  expect(first(taken, helper(true), NOW).view).toMatchObject({
    worker: { name: "Night build", working: true },
    need: null,
  });
  expect(first(taken, helper(false), NOW).view).toMatchObject({
    worker: { working: false },
    need: "Continue the thread, or look at it yourself",
  });
  // A thread that is gone works on nothing.
  expect(first(taken, nobody, NOW).view.worker?.working).toBe(false);
  const over = incident("deploy", { openedAt: at(22), endedAt: at(1), workerThreadId: "helper" });
  expect(first([channel("a", [over])], helper(false), NOW).view).toMatchObject({
    state: "recovered",
    duration: "Failed for 21 min",
    updated: "recovered 1 min ago, reported by a script on this computer",
    need: null,
  });
  // A night later it is still news, until someone here has had an hour to see it.
  const morning = first([channel("a", [{ ...over, endedAt: at(9 * 60) }])], nobody, NOW);
  expect(isOldNews(morning, {}, NOW)).toBe(false);
  expect(isOldNews(morning, { "a:deploy": NOW - 59 * 60_000 }, NOW)).toBe(false);
  expect(isOldNews(morning, { "a:deploy": NOW - 60 * 60_000 }, NOW)).toBe(true);
  expect(
    standingIncidents([channel("a", [{ ...over, endedAt: at(25 * 60) }])], nobody, NOW),
  ).toEqual([]);
});

it("puts what is open first, then the feed's priority, then what needs the user", () => {
  const quiet = { size: "compact", color: "neutral", priority: "normal" } as const;
  const names = standingIncidents(
    [
      channel("quiet", [incident("backup", { need: "Free 20 GB" }), incident("late")], {
        banner: quiet,
      }),
      channel("alerts", [
        incident("over", { endedAt: at(1) }),
        incident("handled", { workerThreadId: "helper" }),
        incident("alone"),
      ]),
      channel("muted", [incident("muted"), incident("muted and over", { endedAt: at(1) })], {
        unreadDot: "muted",
        banner: quiet,
      }),
      channel("off", [incident("off")], { banner: { ...quiet, size: "off" } }),
    ],
    helper(true),
    NOW,
  ).map(({ view }) => [view.title, view.need !== null]);
  expect(names).toEqual([
    ["alone failed", true],
    ["handled failed", false],
    ["backup failed", true],
    // A quieter feed asks for nothing by itself.
    ["late failed", false],
    // Muting silences a channel, but what is open there stays in sight.
    ["muted failed", false],
    ["over failed", false],
  ]);
});

it("says who wrote it, so no text passes for the app's own or the user's", () => {
  const updated = (saidBy: ChannelIncident["saidBy"]) =>
    first([channel("a", [incident("deploy", { saidBy })])], helper(true), NOW).view.updated;
  expect(updated({ kind: "program", name: "deploy-bot" })).toMatch(/by the program “deploy-bot”$/);
  expect(updated({ kind: "agent", threadId: "helper" })).toMatch(/by the agent of “Night build”$/);
  expect(updated({ kind: "agent", threadId: "gone" })).toMatch(/“another thread”$/);
  expect(updated({ kind: "user" })).toMatch(/by you$/);
});

it("calls nobody for an agent whose thread is not loaded yet", () => {
  const loading: IncidentWorkers = new Map([
    ["here:helper", { title: null, working: null, stoppedAt: null }],
  ]);
  const taken = first(
    [channel("a", [incident("deploy", { workerThreadId: "helper" })])],
    loading,
    NOW,
  );
  expect(taken.view).toMatchObject({ worker: { name: "An agent", working: null }, need: null });
  expect(`${whoIsOnIt(taken.view)}|${whatIsNeeded(taken.view)}`).toBe("took it on|");
  expect(taken.loudMark).toBe(at(4));
});

it("names who asks for something and who said that it is over, where another wrote the text", () => {
  const bot = { kind: "program", name: "deploy-bot" } as const;
  const agent = { kind: "agent", threadId: "helper" } as const;
  const workers: IncidentWorkers = new Map([
    ["here:helper", { title: "\u202eNight\n build\u200b", working: true, stoppedAt: null }],
  ]);
  const show = (more: Partial<ChannelIncident>) =>
    first([channel("a", [incident("deploy", { saidBy: bot, ...more })])], workers, NOW).view;
  const need = "Store the password";
  expect(whatIsNeeded(show({ need, needBy: bot }))).toBe("Your turn: Store the password");
  expect(whatIsNeeded(show({ need, needBy: agent }))).toBe(
    "Your turn, says the agent of “Night build”: Store the password",
  );
  // The app itself calls after a failed turn.
  expect(whatIsNeeded(show({ need }))).toBe("Your turn: Store the password");
  const over = show({ endedAt: at(1), endedBy: agent, workerThreadId: "helper" });
  expect(over.updated).toBe("recovered 1 min ago, reported by the agent of “Night build”");
  expect(over.author).toBe("the program “deploy-bot”");
  expect(over.worker?.name).toBe("Night build");
});

it("counts what the machines had no room to send, in feeds with a banner", () => {
  const more = { incidentsLeftOut: 3 };
  expect(
    incidentsLeftOut([
      channel("a", [], {}, more),
      channel("b", [], {}, more),
      channel("muted", [], { unreadDot: "muted" }, more),
      channel("off", [], { banner: { size: "off", color: "red", priority: "high" } }, more),
    ]),
  ).toBe(9);
});

it("puts the one that was loud last in front of its equals", () => {
  const names = standingIncidents(
    [channel("a", [incident("old", { loudAt: at(9) }), incident("new", { loudAt: at(2) })])],
    nobody,
    NOW,
  ).map(({ view }) => view.title);
  expect(names).toEqual(["new failed", "old failed"]);
  // Of those that are over, the latest news leads, whichever was loud last.
  const over = [
    incident("first over", { loudAt: at(3), endedAt: at(2) }),
    incident("last over", { loudAt: at(9), endedAt: at(1) }),
  ];
  expect(first([channel("a", over)], nobody, NOW).view.title).toBe("last over failed");
});

it("never says that something failed for no time", () => {
  const young = { openedAt: at(0), updatedAt: at(0) };
  const duration = (more: Partial<ChannelIncident>) =>
    first([channel("a", [incident("deploy", { ...young, ...more })])], nobody, NOW).view.duration;
  expect(duration({})).toBe("Failing for under 1 min");
  expect(duration({ endedAt: at(0) })).toBe("Failed for under 1 min");
});

it("keeps a banner away until the user is newly needed or the agent on it stops", () => {
  const show = (more: Partial<ChannelIncident>, workers = nobody) =>
    first([channel("a", [incident("deploy", more)])], workers, NOW);
  const hidden = { "a:deploy": show({}).loudMark };
  expect(isPutAway(show({}), {})).toBe(false);
  expect(isPutAway(show({}), hidden)).toBe(true);
  expect(isPutAway(show({ updatedAt: at(0) }), hidden)).toBe(true);
  expect(isPutAway(show({ loudAt: at(0) }), hidden)).toBe(false);

  const taken = { workerThreadId: "helper" };
  expect(isPutAway(show(taken, helper(true, at(9))), hidden)).toBe(true);
  expect(isPutAway(show(taken, helper(false, at(2))), hidden)).toBe(false);
  // Seen in the feed counts the same, until something happens after that.
  expect(isPutAway(show({ seenAt: at(3) }), {})).toBe(true);
  expect(isPutAway(show({ ...taken, seenAt: at(3) }, helper(false, at(2))), {})).toBe(false);
  // Its end marks the alert as read, which hides nothing. What the user put away stays away.
  expect(isPutAway(show({ seenAt: at(0), endedAt: at(0) }), {})).toBe(false);
  expect(isPutAway(show({ seenAt: at(3), endedAt: at(0) }), {})).toBe(true);
  expect(isPutAway(show({ seenAt: at(0), endedAt: at(0) }), hidden)).toBe(true);
});

it("keeps the line about urgent alerts for an older server", () => {
  const { banner: _none, ...settings } = channel("a", []).channel.settings;
  const older = channel("a", [], {}, { unacknowledgedAlerts: { urgent: 2, important: 5 } });
  const entry = { ...older, channel: { ...older.channel, settings } };
  const line = first([entry], nobody, NOW);
  expect(line.view.title).toBe("2 urgent alerts need acknowledgment");
  expect(isPutAway(line, { [line.view.id]: line.loudMark })).toBe(true);
  const silent = { ...settings, raiseBell: false };
  expect(
    standingIncidents([{ ...entry, channel: { ...entry.channel, settings: silent } }], nobody, NOW),
  ).toEqual([]);
});
