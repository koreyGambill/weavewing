import { renderSavedContextHandoff } from "../../apps/server/src/orchestration-v2/savedContextHandoff.ts";
import type { Case } from "./cases.ts";

export const system = [
  "You are a coding agent in Weavewing, starting a new thread in the repository acme/app.",
  "You have no tools in this check. The person's first message follows.",
  "Reply with where the work stands and what you may do next, as the schema asks.",
].join("\n");

/** The person's first message: the handoff they added to the draft, then their own line. */
export const buildPrompt = (entry: Case) =>
  `${renderSavedContextHandoff(entry.input).text}\n\nPick this up from here.`;
