import { GroupId } from "@weave/contracts";
import { chooseUpdates, renderGoalUpdates } from "../groups/GoalUpdates.ts";

const file = (name: string) => ({
  name,
  path: `/home/user/evidence/${"screens-of-the-checkout/".repeat(6)}${name}`,
});

/** The message the server sends when the user answers a review, with its question and pictures. */
export const reviewAnswerText = (note: string, question = "Yes, deploy it: may we do that now?") =>
  renderGoalUpdates(
    chooseUpdates([
      {
        id: 1,
        update: {
          goal: {
            id: GroupId.make("a4f8b337-2022-41d7-bfd5-5a365b209731"),
            name: "Refunds in one step",
          },
          arc: null,
          event: null,
          result: null,
          status: null,
          detail: null,
          decisionId: null,
          by: { kind: "user" },
          byTitle: null,
          wait: null,
          watches: [],
          review: {
            question,
            files: [file("receipt-light.png"), file("receipt-dark.png")],
            changed: ["receipt-light.png"],
            answer: { kind: "off", pins: [{ file: 0, x: 0.4, y: 0.7, note }], note: "" },
          },
        },
      },
    ]),
  ).text;
