import { assert, it } from "@effect/vitest";

import { approvalDiscussMessage } from "./approvalDiscussMessage.ts";

it("names the discussed action so two discussions without notes stay distinct", () => {
  const first = approvalDiscussMessage({ action: "rm -rf build", feedback: undefined });
  const second = approvalDiscussMessage({ action: "git push --force", feedback: " " });
  assert.notEqual(first, second);
  assert.include(first, "`rm -rf build`");
  assert.include(approvalDiscussMessage({ action: " ", feedback: undefined }), "that tool call");
});

it("asks for an explanation and the same call again, and ends with the user's note", () => {
  const plain = approvalDiscussMessage({ action: "rm -rf build", feedback: undefined });
  assert.match(plain, /explain|say what it does/i);
  assert.match(plain, /same call again/);
  const noted = approvalDiscussMessage({ action: "rm -rf build", feedback: " Is it tracked? " });
  assert.match(noted, /answer my note/);
  assert.isTrue(noted.endsWith("\n\nIs it tracked?"));
});

it("quotes a long action only in part", () => {
  const long = approvalDiscussMessage({
    action: `printf '${"x".repeat(500)}'`,
    feedback: undefined,
  });
  assert.isBelow(long.length, 600);
  assert.include(long, "…`");
});
