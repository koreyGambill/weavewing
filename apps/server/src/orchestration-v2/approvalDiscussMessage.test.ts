import { assert, it } from "@effect/vitest";

import { approvalDiscussMessage } from "./approvalDiscussMessage.ts";

it("names the discussed action so two discussions without notes stay distinct", () => {
  const first = approvalDiscussMessage({ action: "rm -rf build", feedback: undefined });
  const second = approvalDiscussMessage({ action: "git push --force", feedback: " " });
  assert.notEqual(first, second);
  assert.include(first, "`rm -rf build`");
  assert.match(first, /request it again\.$/);
  const noted = approvalDiscussMessage({ action: "rm -rf build", feedback: " Is it tracked? " });
  assert.match(noted, /answer what I ask below.*\n\nIs it tracked\?$/s);
  const long = approvalDiscussMessage({
    action: `printf '${"x".repeat(500)}'`,
    feedback: undefined,
  });
  assert.isBelow(long.length, 400);
});
