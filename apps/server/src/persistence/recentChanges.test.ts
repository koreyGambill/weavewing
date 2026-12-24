import { type ApplicationStoredEvent, ThreadId } from "@weave/contracts";
import { assert, it } from "@effect/vitest";

import { makeRecentChanges } from "./recentChanges.ts";

const change = (sequence: number, id: string, type = "node.updated") =>
  ({
    sequence,
    event: { type, threadId: ThreadId.make(id) },
  }) as unknown as ApplicationStoredEvent;

it("names each thread that changed once, oldest first, up to the newest event", () => {
  const recent = makeRecentChanges();
  const since = (sequence: number) => {
    const answer = recent.since(sequence);
    return (
      answer && [
        answer.through,
        ...answer.changes.map(({ change }) =>
          "event" in change ? `${change.event.threadId}@${change.sequence}` : "",
        ),
      ]
    );
  };
  assert.isNull(since(0), "nothing published yet");
  for (const [sequence, id] of [
    [101, "a"],
    [102, "b"],
    [103, "a"],
  ] as const) {
    recent.record(change(sequence, id));
  }
  assert.deepEqual(since(100), [103, "b@102", "a@103"]);
  assert.deepEqual(since(102), [103, "a@103"]);
  assert.deepEqual(since(103), [103]);
  assert.isNull(since(99), "from before the first event published here");
  assert.isNull(since(104), "newer than anything published here");

  recent.record(change(105, "c"));
  assert.isNull(since(103), "nobody reported event 104");
  assert.deepEqual(since(104), [105, "c@105"]);
});

it("keeps the 200 newest changes and does not answer for older ones", () => {
  const recent = makeRecentChanges();
  for (let sequence = 1; sequence <= 50_000; sequence++) {
    recent.record(change(sequence, `thread-${sequence % 300}`));
  }
  assert.isNull(recent.since(49_799));
  const answer = recent.since(49_800);
  assert.lengthOf(answer?.changes ?? [], 200);
  assert.strictEqual(answer?.changes[0]?.change.sequence, 49_801);
});

it("starts over after events that could still be taken back", () => {
  const recent = makeRecentChanges();
  recent.record(change(1, "a"));
  recent.forget();
  assert.isNull(recent.since(0));
  assert.isNull(recent.since(1));
  recent.record(change(2, "b"));
  assert.isNull(recent.since(0));
  assert.lengthOf(recent.since(1)?.changes ?? [], 1);
});

it("remembers a thread's last event that was no transcript update", () => {
  const recent = makeRecentChanges();
  for (const [sequence, id, type] of [
    [1, "a", "run.updated"],
    [2, "b", "message.updated"],
    [3, "a", "message.updated"],
  ] as const) {
    recent.record(change(sequence, id, type));
  }
  assert.deepEqual(
    recent.since(0)?.changes.map((entry) => [entry.change.sequence, entry.otherAt]),
    [
      [2, 0],
      [3, 1],
    ],
  );
});
