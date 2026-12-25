import { assert, it } from "@effect/vitest";
import { MessageId, RunId } from "@weave/contracts";

import { restartContinuationMessageId } from "../restartContinuationMessage.ts";
import { goalLookMessageId, isGoalLookRun } from "./goalLookThread.ts";

const run = (id: string, userMessageId: MessageId, source?: string) => ({
  id: RunId.make(id),
  userMessageId,
  ...(source === undefined ? {} : { restartContinuationOfRunId: RunId.make(source) }),
});
const continues = (id: string, source: string) =>
  run(id, restartContinuationMessageId(RunId.make(source)), source);
const look = run("1", goalLookMessageId("L1"));
const other = run("1", MessageId.make("somebody's message"));

it.each([
  ["the look's own turn", [look], true],
  ["that turn after two restarts", [look, continues("2", "1"), continues("3", "2")], true],
  [
    "a turn that another message joined",
    [{ ...look, inputMessageIds: [look.userMessageId, MessageId.make("Say fine.")] }],
    false,
  ],
  [
    "a restarted turn that another message had joined",
    [
      { ...look, inputMessageIds: [look.userMessageId, MessageId.make("Say fine.")] },
      continues("2", "1"),
    ],
    false,
  ],
  ["a later message in the thread", [look, run("2", MessageId.make("Say fine."))], false],
  ["a message that only claims to go on", [look, run("2", MessageId.make("x"), "1")], false],
  ["a restarted turn of somebody else", [other, continues("2", "1")], false],
  ["another look's turn", [run("1", goalLookMessageId("L2"))], false],
  ["a circle", [continues("1", "2"), continues("2", "1")], false],
])("%s", (_name, runs, isLook) => {
  assert.equal(isGoalLookRun(runs.at(-1), runs, "L1"), isLook);
});

it("no turn", () => {
  assert.isFalse(isGoalLookRun(undefined, [look], "L1"));
});
