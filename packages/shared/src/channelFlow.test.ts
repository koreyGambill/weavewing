import type { ChannelPost, ChannelReply } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import {
  bodySaysTitle,
  channelFlow,
  continuesFlow,
  isUnreadMessage,
  matchesSearch,
  postFromText,
  searchWord,
} from "./channelFlow.ts";
import { channelReadState } from "./feedPostState.ts";

const at = (minute: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(Date.UTC(2026, 11, 1, 10, minute)));
const reply = (id: number, minute: number, kind: "agent" | "user" = "agent") =>
  ({ id, body: "Yes", createdAt: at(minute), author: { kind, id: kind } }) as ChannelReply;
const post = (id: number, minute: number, fields: Partial<ChannelPost> = {}) => ({
  sourceKey: "backups",
  key: `backups:${id}`,
  post: {
    id,
    title: `Report ${id}`,
    body: "",
    createdAt: at(minute),
    author: { kind: "system", id: "script" },
    ...fields,
  } as ChannelPost,
});

it("puts answers into the conversation at their own time", () => {
  const flow = channelFlow([post(2, 5), post(1, 0, { replies: [reply(7, 9), reply(6, 3)] })]);
  expect(flow.map(({ key }) => key)).toEqual([
    "backups:1",
    "backups:1:6",
    "backups:2",
    "backups:1:7",
  ]);
});

it("starts a new group for another sender, an answer and a gap of more than an hour", () => {
  const user = { kind: "user", id: "local-user" } as const;
  const flow = channelFlow([
    post(1, 0),
    post(2, 60),
    post(3, 121),
    post(4, 122, { author: user, replies: [reply(1, 123, "user")] }),
  ]);
  expect(flow.map((message, index) => continuesFlow(flow[index - 1], message))).toEqual([
    false,
    true,
    false,
    false,
    false,
  ]);
});

it("leaves the user's own messages read, but not those of a user elsewhere", () => {
  const state = channelReadState({ readThroughPostId: 4, unreadCount: 1 });
  const unread = (fields: Partial<ChannelPost>) =>
    channelFlow([post(5, 0, fields)]).map((message) => isUnreadMessage(message, state));
  const user = { kind: "user", id: "local-user" } as const;
  expect(unread({})).toEqual([true]);
  expect(unread({ author: user })).toEqual([false]);
  expect(unread({ author: user, origin: "outside" })).toEqual([true]);
  expect(
    unread({
      author: user,
      replies: [reply(1, 1), reply(2, 2), reply(3, 3, "user")],
      newAnswersFrom: 2,
    }),
  ).toEqual([false, false, true, false]);
});

it("shows only messages with the words to show and none with a word to hide", () => {
  const words = [searchWord("deploy"), searchWord(" -Website ")].filter((word) => word !== null);
  expect(words).toEqual([
    { text: "deploy", hide: false },
    { text: "Website", hide: true },
  ]);
  expect(searchWord(" - ")).toBeNull();
  expect(matchesSearch("Deploy of the shop", words)).toBe(true);
  expect(matchesSearch("Deploy of the website", words)).toBe(false);
  expect(matchesSearch("Backup of the shop", words)).toBe(false);
});

it("makes a post of typed text without losing or repeating a word", () => {
  expect(postFromText(" Hold the deploy \n\nUntil *lunch*. ")).toEqual({
    title: "Hold the deploy",
    body: "Until *lunch*.",
  });
  const long = `${"word ".repeat(40)}end\nand more`;
  const { title, body } = postFromText(long);
  expect(title.length).toBeLessThanOrEqual(120);
  expect(title.endsWith("word…")).toBe(true);
  expect(body).toBe(long);
  expect(bodySaysTitle({ title, body })).toBe(true);
  expect(bodySaysTitle({ title: "Hold the deploy", body: "Until lunch." })).toBe(false);
});
