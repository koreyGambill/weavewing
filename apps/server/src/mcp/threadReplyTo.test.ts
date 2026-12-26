import { expect, it } from "@effect/vitest";
import { MessageId, type OrchestrationV2ThreadProjection, RunId, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";

import type { ProjectionRecordFilter } from "../orchestration-v2/ProjectionStore.ts";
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
    turn: "rewound twice",
    runs: [
      run("1", "completed", batch),
      run("2", "completed", { contextRewindOfRunId: "1" }),
      run("3", "running", { contextRewindOfRunId: "2" }),
    ],
    numbers: ["asked", "also", "from-2", "from-3"],
  },
  {
    turn: "rewound and steered",
    runs: [
      run("1", "completed", batch),
      run("2", "running", {
        contextRewindOfRunId: "1",
        inputMessageIds: [MessageId.make("from-2"), MessageId.make("steer")],
      }),
    ],
    numbers: ["asked", "also", "from-2", "steer"],
  },
  {
    turn: "restarted twice and then steered",
    runs: [
      run("1", "cancelled", batch),
      run("2", "cancelled", { restartContinuationOfRunId: "1" }),
      run("3", "running", {
        restartContinuationOfRunId: "2",
        inputMessageIds: [MessageId.make("from-3"), MessageId.make("steer")],
      }),
    ],
    numbers: ["asked", "also", "steer"],
  },
  {
    turn: "steered, rewound and then restarted",
    runs: [
      run("1", "completed", batch),
      run("2", "cancelled", {
        contextRewindOfRunId: "1",
        inputMessageIds: [MessageId.make("from-2"), MessageId.make("steer")],
      }),
      run("3", "running", { restartContinuationOfRunId: "2" }),
    ],
    numbers: ["asked", "also", "from-2", "steer"],
  },
  {
    turn: "restarted, with its first run missing",
    runs: [run("2", "running", { restartContinuationOfRunId: "1" })],
    numbers: [],
  },
  {
    turn: "restarted, with a steer that an older version dropped",
    runs: [
      run("1", "cancelled", { dropped: MessageId.make("steer") }),
      run("2", "running", {
        restartContinuationOfRunId: "1",
        inputMessageIds: [MessageId.make("from-2"), MessageId.make("later")],
      }),
    ],
    numbers: [],
  },
  {
    turn: "restarted, after the user wrote why they declined a request",
    runs: [
      run("1", "cancelled", { ...batch, note: MessageId.make("declined") }),
      run("2", "running", {
        restartContinuationOfRunId: "1",
        inputMessageIds: [MessageId.make("from-2"), MessageId.make("steer")],
      }),
    ],
    numbers: ["asked", "also", "steer"],
  },
  {
    turn: "rewound, with a message missing",
    runs: [
      run("1", "completed", {
        inputMessageIds: [MessageId.make("gone"), MessageId.make("also")],
      }),
      run("2", "running", { contextRewindOfRunId: "1" }),
    ],
    numbers: [],
  },
  {
    turn: "new",
    runs: [run("1", "completed", batch), run("2", "running")],
    numbers: ["from-2"],
  },
])("replyTo in a $turn turn numbers the messages the turn has read", ({ runs, numbers }) =>
  Effect.gen(function* () {
    const threads = {
      getThreadRecords: (_threadId: ThreadId, _fields: unknown, filter?: ProjectionRecordFilter) =>
        Effect.succeed({
          // As the store: only what the filter names, so reading too much or too little shows.
          runs: runs.filter(
            ({ id, status }) =>
              filter?.runIds?.includes(id) ||
              (filter?.runStatuses as ReadonlyArray<string> | undefined)?.includes(status),
          ),
          turnItems: runs.flatMap((candidate) => {
            if (!filter?.turnItemRunIds?.includes(candidate.id)) return [];
            const steer = {
              type: "user_message",
              inputIntent: "steer",
              runId: candidate.id,
              text: "Do it",
            };
            return [
              ...("dropped" in candidate
                ? [{ ...steer, messageId: candidate.dropped, origin: { kind: "thread" } }]
                : []),
              // The note on a declined request is stored as a steer without a sender.
              ...("note" in candidate ? [{ ...steer, messageId: candidate.note }] : []),
            ];
          }),
          messages: (filter?.messageIds ?? [])
            .filter((id) => id !== "gone")
            .map((id) => ({
              id,
              text: "Do it",
              origin: runs.some(
                (candidate) =>
                  candidate.userMessageId === id && "restartContinuationOfRunId" in candidate,
              )
                ? { kind: "system", event: "restart continuation" }
                : { kind: "thread" },
            })),
        } as unknown as OrchestrationV2ThreadProjection),
    } as unknown as ThreadManagement.ThreadManagementService["Service"];
    const resolve = (n: number) => resolveThreadReplyTo(threads, ThreadId.make("thread"), n);
    const resolved = yield* Effect.forEach(numbers, (_, index) => resolve(index + 1));
    expect(resolved).toEqual(numbers);
    expect((yield* resolve(numbers.length + 1).pipe(Effect.flip)).code).toBe("invalid_request");
  }),
);
