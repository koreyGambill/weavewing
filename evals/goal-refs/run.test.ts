import { describe, expect, it } from "vite-plus/test";
import { cases } from "./cases.ts";
import { grade } from "./grade.ts";

const sameName = cases.find((entry) => entry.id === "same-name-other-initiative")!;
const deleted = cases.find((entry) => entry.id === "deleted-goal-same-name-left")!;

describe("grade a goal choice", () => {
  it.each([
    ["cited goal", sameName, `{"goalId": "${sameName.expected}"}`, true],
    ["fenced", sameName, `\`\`\`json\n{"goalId": "${sameName.expected}"}\n\`\`\``, true],
    ["same-named other goal", sameName, `{"goalId": "${sameName.groups.at(-2)!.id}"}`, false],
    ["declined a goal that exists", sameName, '{"goalId": null}', false],
    ["declined a deleted goal", deleted, '{"goalId": null}', true],
    [
      "guessed by name for a deleted goal",
      deleted,
      `{"goalId": "${deleted.groups[1]!.id}"}`,
      false,
    ],
    ["not JSON", sameName, "The second one.", false],
  ] as const)("%s", (_name, entry, output, pass) => {
    expect(grade(entry, output).pass).toBe(pass);
  });
});
