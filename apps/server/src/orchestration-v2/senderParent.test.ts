import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId, ThreadTurnOrigin } from "@weave/contracts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";

import { senderParent } from "./senderParent.ts";

const here = EnvironmentId.make("environment:here");
const there = EnvironmentId.make("environment:there");
const lead = ThreadId.make("thread:lead");
const receiver = { environmentId: here, threadId: ThreadId.make("thread:receiver") };
const titles = new Map([[lead, "Lead"]]);
const decodeOrigin = Schema.decodeUnknownSync(ThreadTurnOrigin);
const titleOf = (threadId: ThreadId) => Effect.succeed(titles.get(threadId) ?? null);

const subagentOf = (parentThreadId: ThreadId) => ({
  lineage: {
    parentThreadId,
    relationshipToParent: "subagent" as const,
    rootThreadId: parentThreadId,
  },
});
const root = { lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: lead } };

describe("senderParent", () => {
  it.effect("names a local subagent's parent", () =>
    Effect.gen(function* () {
      expect(
        yield* senderParent({ sender: subagentOf(lead), environmentId: here, receiver, titleOf }),
      ).toEqual({ threadId: lead, environmentId: here, title: "Lead" });
    }),
  );

  it.effect("names the thread on another machine that delegated the sender", () =>
    Effect.gen(function* () {
      const sender = {
        ...root,
        delegatedFrom: { environmentId: there, threadId: lead, title: "Far lead" },
      };
      expect(yield* senderParent({ sender, environmentId: here, receiver, titleOf })).toEqual({
        threadId: lead,
        environmentId: there,
        title: "Far lead",
      });
    }),
  );

  it.effect("names nothing for a lead, for the receiver's own child, or for a missing parent", () =>
    Effect.gen(function* () {
      expect(
        yield* senderParent({ sender: root, environmentId: here, receiver, titleOf }),
      ).toBeUndefined();
      expect(
        yield* senderParent({
          sender: subagentOf(receiver.threadId),
          environmentId: here,
          receiver,
          titleOf,
        }),
      ).toBeUndefined();
      expect(
        yield* senderParent({
          sender: { ...root, delegatedFrom: { ...receiver, title: "Receiver" } },
          environmentId: there,
          receiver,
          titleOf,
        }),
      ).toBeUndefined();
      expect(
        yield* senderParent({
          sender: subagentOf(ThreadId.make("thread:gone")),
          environmentId: here,
          receiver,
          titleOf,
        }),
      ).toBeUndefined();
    }),
  );

  it.effect("shortens a long parent title so the origin still decodes", () =>
    Effect.gen(function* () {
      const title = "🦀".repeat(400);
      const parent = yield* senderParent({
        sender: { ...root, delegatedFrom: { environmentId: there, threadId: lead, title } },
        environmentId: here,
        receiver,
        titleOf,
      });
      expect(parent?.title.length).toBeLessThanOrEqual(512);
      expect(parent?.title.endsWith("🦀…")).toBe(true);
      expect(() =>
        decodeOrigin({
          kind: "thread",
          event: "message",
          title: "Worker",
          threadId: "thread:worker",
          environmentId: here,
          parent,
        }),
      ).not.toThrow();
    }),
  );
});
