import type { OrchestrationV2TurnItem } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import {
  approvalAnswerRefusal,
  ONLY_USER_ANSWERS,
  questionAnswerRefusal,
} from "./approvalAnswer.ts";

const offers = {
  label: "Always allow this command",
  allows: "Only `npm test`.",
  lasts: "A while.",
};
const card = (fields: object) =>
  ({ type: "approval_request", ...fields }) as unknown as OrchestrationV2TurnItem;
const byUser = true;

it("takes only the user's answer, and only what the card offered", () => {
  const once = card({ options: [{ decision: "accept", label: "Approve" }] });
  expect(approvalAnswerRefusal({ byUser, decision: "accept" }, once)).toBeUndefined();
  expect(approvalAnswerRefusal({ byUser, decision: "decline" }, once)).toBeUndefined();
  expect(approvalAnswerRefusal({ byUser, decision: "acceptForSession" }, once)).toBeDefined();
  expect(approvalAnswerRefusal({ byUser, decision: undefined }, once)).toBeDefined();
  expect(approvalAnswerRefusal({ byUser: false, decision: "accept" }, once)).toBeDefined();
  expect(approvalAnswerRefusal({ decision: "decline" }, once)).toBeDefined();
});

it("lets an approval cover the same action again only where the card offered that", () => {
  const same = { byUser, decision: "accept", repeat: true } as const;
  expect(approvalAnswerRefusal(same, card({ repeat: offers }))).toBeUndefined();
  expect(approvalAnswerRefusal(same, card({}))).toBeDefined();
  expect(approvalAnswerRefusal(same, undefined)).toBeDefined();
  // It widens an approval once, never one for everything.
  expect(
    approvalAnswerRefusal({ ...same, decision: "acceptForSession" }, card({ repeat: offers })),
  ).toBeDefined();
});

it("takes no standing choice for a question, and an only-user one from nobody but the user", () => {
  const marked = { onlyUser: true };
  for (const byUser of [false, undefined])
    expect(questionAnswerRefusal({ byUser, decision: undefined }, marked)).toBe(ONLY_USER_ANSWERS);
  expect(questionAnswerRefusal({ byUser: true, decision: undefined }, marked)).toBeUndefined();
  for (const request of [marked, {}]) {
    for (const decision of ["acceptForSession", "acceptAlways"] as const)
      expect(questionAnswerRefusal({ byUser: true, decision }, request)).toBeDefined();
    expect(
      questionAnswerRefusal({ byUser: true, decision: "accept", repeat: true }, request),
    ).toBeDefined();
  }
});
