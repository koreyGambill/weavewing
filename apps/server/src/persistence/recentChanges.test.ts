import { ThreadId } from "@weave/contracts";
import { assert, it } from "@effect/vitest";

import { makeRecentChanges } from "./recentChanges.ts";

/** Repeatable, so a failing round can be run again by its seed. */
const randomFrom = (seed: number) => {
  let state = seed;
  return (below: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
};

it.each(Array.from({ length: 40 }, (_, seed) => seed))(
  "names every change a client missed, whatever is rolled back or dropped midway (seed %i)",
  (seed) => {
    const pick = randomFrom(seed + 1);
    const changes = makeRecentChanges();
    const threads = Array.from({ length: 12 }, (_, index) => ThreadId.make(`thread-${index}`));
    let head = 500;
    let answered = 0;
    let unanswered = 0;
    /** What a client still has to hear about: threads changed after the state it holds. */
    const clients = [0, 1, 2].map(() => ({ cursor: head, missed: new Set<ThreadId>() }));

    for (let step = 0; step < 600; step++) {
      const written = Array.from({ length: 1 + pick(4) }, () => threads[pick(threads.length)]!);
      const rolledBack = pick(5) === 0;
      written.forEach((threadId, index) =>
        changes.record({ sequence: head + 1 + index, event: { threadId } }),
      );
      const ask = (client: (typeof clients)[number]) => {
        const answer = changes.between({ afterSequence: client.cursor, through: head });
        if (answer === null) {
          unanswered += 1;
          return;
        }
        answered += 1;
        // Exactly what was missed: a rolled-back write changed nothing.
        assert.sameMembers(
          answer.map((change) => ("event" in change ? change.event.threadId : null)),
          [...client.missed],
        );
        const named = answer.map((change) => ("event" in change ? change.event.threadId : null));
        // The connection may drop after any item; the client then holds that item's sequence.
        const received = pick(answer.length + 1);
        for (const [index, change] of answer.slice(0, received).entries()) {
          assert.isAbove(change.sequence, client.cursor);
          assert.isAtMost(change.sequence, head);
          client.cursor = change.sequence;
          client.missed.delete(named[index]!);
        }
        if (received === answer.length) client.cursor = head;
      };
      // Before the commit, and before a rollback is noticed.
      ask(clients[pick(clients.length)]!);
      if (!rolledBack) {
        for (const threadId of written) {
          head += 1;
          for (const client of clients) client.missed.add(threadId);
        }
      }
      ask(clients[pick(clients.length)]!);
    }
    assert.strictEqual(answered, 1_200 - unanswered);
    assert.isBelow(unanswered, 10);
  },
);

it("does not answer for what it did not see", () => {
  const changes = makeRecentChanges();
  const write = (sequence: number, id: string) =>
    changes.record({ sequence, event: { threadId: ThreadId.make(id) } });
  const between = (afterSequence: number, through: number) =>
    changes.between({ afterSequence, through })?.map(({ sequence }) => sequence) ?? null;

  assert.isNull(between(0, 0));
  write(101, "a");
  write(102, "b");
  assert.deepEqual(between(100, 102), [101, 102]);
  assert.isNull(between(99, 102), "before this process wrote anything");
  assert.isNull(between(100, 103), "something else wrote event 103");
  write(104, "c");
  assert.isNull(between(102, 104), "event 103 is still unknown");
  assert.deepEqual(between(103, 104), [104]);
});
