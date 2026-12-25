import type { GoalLookAnswer } from "@weave/contracts";
import { goalLookPrompt } from "../../apps/server/src/orchestration-v2/groups/goalLookPrompt.ts";
import type { Case } from "./cases.ts";

const TODAY = "2026-12-24";
const AT = "2026-12-24T13:02:00.000Z";

/** The server's own prompt for the case, as its first or second look. */
export const buildPrompt = (
  entry: Case,
  paths: { readonly project: string; readonly results: string },
) => {
  const claim: GoalLookAnswer | undefined = entry.claim && {
    ...entry.claim,
    lookId: "first",
    look: "first",
    at: AT,
    verdict: "wrong",
  };
  return goalLookPrompt({
    goal: { name: "The finished work" },
    watch: {
      promise: entry.promise,
      look: entry.look,
      state: claim === undefined ? "quiet" : "second-look",
      since: TODAY,
      answers: claim === undefined ? [] : [claim],
      falseAlarms: entry.falseAlarm === undefined ? [] : [{ at: AT, reason: entry.falseAlarm }],
    },
    look: { look: claim === undefined ? "first" : "second" },
    today: TODAY,
    version: "0.2.0",
    projectPath: paths.project,
    logPaths: [],
    resultsPath: entry.results === undefined ? null : paths.results,
  });
};
