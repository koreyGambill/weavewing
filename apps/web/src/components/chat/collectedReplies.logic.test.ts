import { ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  answeredThreadIds,
  type CollectedReplies,
  firstLine,
  startsOpen,
} from "./collectedReplies.logic";

const reply = (name: string, text: string) => ({
  threadId: ThreadId.make(name),
  title: name,
  text,
});
const source = (ask: string, replies: CollectedReplies["replies"]): CollectedReplies => ({
  kind: "thread_replies",
  ask,
  replies,
  waitingFor: [],
});

describe("startsOpen", () => {
  it("opens up to three short replies", () => {
    const short = reply("a", "Ready.");
    expect(startsOpen({ replies: [short, short, short] })).toBe(true);
    expect(startsOpen({ replies: [short, short, short, short] })).toBe(false);
    expect(startsOpen({ replies: [short, reply("b", "x".repeat(401))] })).toBe(false);
    expect(startsOpen({ replies: [reply("c", "line\n".repeat(7))] })).toBe(false);
  });
});

describe("firstLine", () => {
  it("skips a heading when text follows it", () => {
    expect(firstLine("## Answer\n\nReady for the release.\nMore.")).toBe("Ready for the release.");
    expect(firstLine("## Done")).toBe("Done");
    expect(firstLine("```\ncode\n```")).toBe("code");
  });
});

describe("answeredThreadIds", () => {
  it("counts replies from every message about the same question only", () => {
    const answered = answeredThreadIds("one", [
      source("one", [reply("a", "Ready.")]),
      undefined,
      { kind: "system" },
      source("one", [reply("b", "Ready.")]),
      source("two", [reply("c", "Ready.")]),
    ]);
    expect([...answered]).toEqual(["a", "b"]);
  });
});
