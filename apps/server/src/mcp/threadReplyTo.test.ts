import { expect, it } from "@effect/vitest";
import { MessageId, type OrchestrationV2ThreadProjection, RunId, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";

import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { resolveThreadReplyTo } from "./threadReplyTo.ts";

const run = (id: string, status: string, fields: object = {}) => ({
  id: RunId.make(id),
  ordinal: Number(id),
  status,
  userMessageId: MessageId.make(`from-${id}`),
  ...fields,
});
const batch = { inputMessageIds: [MessageId.make("asked"), MessageId.make("also")] };

it.effect.each([
  {
    turn: "restarted",
    runs: [run("1", "cancelled", batch), run("2", "running", { restartContinuationOfRunId: "1" })],
    numbers: ["asked", "also", "from-2"],
  },
  {
    turn: "rewound twice",
    runs: [
      run("1", "completed", batch),
      run("2", "completed", { contextRewindOfRunId: "1" }),
      run("3", "running", { contextRewindOfRunId: "2" }),
    ],
    numbers: ["asked", "also", "from-2", "from-3"],
  },
  {
    turn: "rewound, then restarted and steered",
    runs: [
      run("1", "completed", batch),
      run("2", "cancelled", { contextRewindOfRunId: "1" }),
      run("3", "running", {
        restartContinuationOfRunId: "2",
        inputMessageIds: [MessageId.make("from-3"), MessageId.make("steer")],
      }),
    ],
    numbers: ["asked", "also", "from-2", "from-3", "steer"],
  },
  {
    turn: "new",
    runs: [run("1", "completed", batch), run("2", "running")],
    numbers: ["from-2"],
  },
])("replyTo in a $turn turn numbers the messages the turn has read", ({ runs, numbers }) =>
  Effect.gen(function* () {
    const threads = {
      getThreadRecords: (
        _threadId: ThreadId,
        _fields: unknown,
        filter?: { readonly messageIds?: ReadonlyArray<MessageId> },
      ) =>
        Effect.succeed({
          runs,
          messages: (filter?.messageIds ?? []).map((id) => ({
            id,
            text: "Do it",
            origin: { kind: "thread" },
          })),
        } as unknown as OrchestrationV2ThreadProjection),
    } as unknown as ThreadManagement.ThreadManagementService["Service"];
    const resolve = (n: number) => resolveThreadReplyTo(threads, ThreadId.make("thread"), n);
    const resolved = yield* Effect.forEach(numbers, (_, index) => resolve(index + 1));
    expect(resolved).toEqual(numbers);
    expect((yield* resolve(numbers.length + 1).pipe(Effect.flip)).code).toBe("invalid_request");
  }),
);
