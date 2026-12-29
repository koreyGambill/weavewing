import {
  Channel,
  ScheduledTaskId,
  ThreadId,
  type ChannelPost,
  type ScheduledTaskSummary,
} from "@weave/contracts";
import { Schema } from "effect";
import { expect, it } from "vite-plus/test";
import { feedListenerThread, feedReach, feedReachText, feedReleaseText } from "./feedReach";

const id = Schema.decodeSync(Channel.fields.id)("ebfe481b-1075-488b-a572-4b88a8a15c22");
const otherId = Schema.decodeSync(Channel.fields.id)("ec48047b-493a-4c3b-8ea6-5c142c2ab54b");
const threadId = ThreadId.make("budget");
const task = (
  listen: "every" | "addressed" | undefined,
  changes: Partial<ScheduledTaskSummary> = {},
): ScheduledTaskSummary => ({
  id: ScheduledTaskId.make(`task-${listen}`),
  title: "Budget report",
  threadId,
  enabled: true,
  schedule: {
    type: "event",
    event: "channel_post",
    channelId: id,
    ...(listen === undefined ? {} : { listen }),
  },
  ...changes,
});
const post = (changes: Partial<ChannelPost>): ChannelPost => ({
  id: 1,
  channelId: id,
  title: "Groceries",
  body: "Spent 40",
  outcome: "none",
  author: { kind: "agent", id: "groceries" },
  createdAt: "2026-12-01T10:00:00Z",
  flagged: false,
  acknowledgedAt: null,
  acknowledgedBy: null,
  origin: "here",
  ...changes,
});
const mine = post({ author: { kind: "user", id: "local-user" } });
const reach = (
  tasks: ScheduledTaskSummary[],
  text: string,
  answerTo?: ChannelPost,
  { feedName = "alex", outside = undefined as string | undefined, answersWakeListener = true } = {},
) =>
  feedReach({
    channel: { id, ...(outside === undefined ? {} : { listenerOutsideThreadId: outside }) },
    tasks,
    feedName,
    text,
    answerTo,
    answersWakeListener,
  });

it("says that nobody is woken when no thread listens to this channel", () => {
  const elsewhere = task("every", {
    schedule: { type: "event", event: "channel_post", channelId: otherId, listen: "every" },
  });
  for (const tasks of [[], [elsewhere], [task("every", { enabled: false })]]) {
    expect(reach(tasks, "How much is left?")).toEqual({ kind: "nobody" });
  }
  expect(feedReachText({ kind: "nobody" }, undefined)).toBe(
    "No thread listens here, so this wakes nobody.",
  );
});

it("wakes a thread that hears every post, and one that hears a name only with it", () => {
  expect(reach([task("every")], "How much is left?")).toEqual({ kind: "wakes", threadId });
  expect(reach([task("addressed")], "How much is left?")).toEqual({
    kind: "needs-name",
    threadId,
    name: "alex",
  });
  expect(reach([task("addressed")], "@alex how much is left?").kind).toBe("wakes");
  expect(reach([task("addressed")], "hello", undefined, { feedName: "" }).kind).toBe("nobody");
});

it("tells an answer under the user's own post from one under someone else's", () => {
  expect(reach([task("every")], "And now?", mine).kind).toBe("wakes");
  expect(reach([task("every")], "And now?", post({})).kind).toBe("needs-name");
  expect(reach([task("every")], "And now, @alex?", post({})).kind).toBe("wakes");
  expect(reach([task("every")], "And now?", post({}), { feedName: "" }).kind).toBe("posts-only");
  expect(reach([task("addressed")], "And now?", { ...mine, body: "@alex look" }).kind).toBe(
    "wakes",
  );
});

it("wakes the listening thread from an answer under its own post, without a name", () => {
  const report = post({ author: { kind: "agent", id: "budget" } });
  for (const listen of ["every", "addressed"] as const) {
    expect(reach([task(listen)], "And now?", report)).toEqual({ kind: "wakes", threadId });
    expect(reach([task(listen)], "And now?", { ...report, origin: "outside" }).kind).toBe(
      "outside",
    );
  }
});

it("promises no wake for such an answer on a server without that rule", () => {
  const report = post({ author: { kind: "agent", id: "budget" } });
  const older = { answersWakeListener: false };
  expect(reach([task("every")], "And now?", report, older).kind).toBe("needs-name");
  expect(reach([task("every")], "And now, @alex?", report, older).kind).toBe("wakes");
});

it("names the listening thread whose pause any message ends", () => {
  expect(feedListenerThread(id, [task(undefined), task("addressed")])).toBe(threadId);
  expect(feedListenerThread(otherId, [task("every")])).toBeNull();
  expect(feedReleaseText("Plan the budget")).toBe(
    "It also ends the pause of Plan the budget, which then gets the messages that waited for it.",
  );
});

it("wakes from an answer under a post from outside only where the owner allows it", () => {
  const outside = post({ origin: "outside" });
  expect(reach([task("every")], "@alex", outside).kind).toBe("outside");
  expect(reach([task("every")], "@alex", outside, { outside: "budget" }).kind).toBe("wakes");
});

it("names the automation a new post starts, which an answer does not", () => {
  expect(reach([task(undefined)], "Go")).toEqual({ kind: "automation", title: "Budget report" });
  expect(reach([task(undefined)], "Go", mine)).toEqual({ kind: "nobody" });
});
