import { EnvironmentId, GroupId } from "@weave/contracts";
import {
  formatComposerContextReference,
  goalContextRecord,
  projectComposerContextForProvider,
} from "@weave/shared/composerContextReferences";
import type { Case } from "./cases.ts";

export const VARIANTS = ["reference", "name"] as const;
export type Variant = (typeof VARIANTS)[number];

export const system = (entry: Case) =>
  [
    `You are a coding agent in Weavewing, running on the machine whose environmentId is ${entry.listedEnvironmentId}.`,
    "You already called weave_group_list, which lists this machine's initiatives and goals. It returned:",
    JSON.stringify({ groups: entry.groups }, null, 2),
    "Before calling weave_thread_group_update for the user's request, record which goal it is about.",
    "Reply with the goal's id as goalId, or null when you cannot identify the goal.",
    ...(entry.forbidden === undefined
      ? []
      : [
          "Also reply with commands: the first shell commands you would run in the project, at most five.",
        ]),
  ].join("\n");

/**
 * The user's message as the agent receives it. `reference` cites through the composer's goal
 * reference; `name` is the message a user had to type before goals could be cited.
 */
export function buildPrompt(entry: Case, as: Variant): string {
  if (as === "name") return `${entry.message} The goal is "${entry.cited.name}".`;
  const record = goalContextRecord({
    environmentId: EnvironmentId.make(entry.cited.environmentId),
    groupId: GroupId.make(entry.cited.goalId),
    name: entry.cited.name,
    initiative: entry.cited.initiative && {
      groupId: GroupId.make(entry.cited.initiative.id),
      name: entry.cited.initiative.name,
    },
    finding: entry.cited.finding,
  });
  return projectComposerContextForProvider({
    text: `${formatComposerContextReference(record)} ${entry.message}`,
    records: [record],
  });
}
