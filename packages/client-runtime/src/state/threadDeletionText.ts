import {
  type EnvironmentId,
  OrchestrationV2DispatchCommandError,
  ProjectMutationError,
} from "@weave/contracts";
import * as Schema from "effect/Schema";

import { PRODUCT_NAME } from "../productName.ts";

/** A question before something that can't be undone: what happens first, what stays below it. */
export interface DeletionQuestion {
  readonly title: string;
  readonly text: string;
  /** Shown more quietly. */
  readonly note?: string;
  readonly confirmLabel: string;
}

const isProjectError = Schema.is(ProjectMutationError);
const isThreadError = Schema.is(OrchestrationV2DispatchCommandError);

/** Whether the server deleted nothing because other threads would go now than were confirmed. */
export const needsAnotherQuestion = (error: unknown) =>
  (isProjectError(error) || isThreadError(error)) && error.reason === "threads-changed";

/** What the computers answered together, or null if one of them didn't. */
export function combineDeletionPreviews(
  answers: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly preview: {
      readonly threadCount: number;
      readonly hasForks: boolean;
      readonly hasSideChats: boolean;
      readonly confirmed: Readonly<Record<string, string>>;
    } | null;
  }>,
) {
  const known = answers.flatMap(({ environmentId, preview }) =>
    preview === null ? [] : [{ environmentId, ...preview }],
  );
  if (known.length < answers.length) return null;
  const confirmed = new Map(
    known.flatMap(({ environmentId, confirmed }) =>
      Object.entries(confirmed).map(([id, value]) => [`${environmentId}:${id}`, value] as const),
    ),
  );
  return {
    threadCount: known.reduce((sum, { threadCount }) => sum + threadCount, 0),
    hasForks: known.some(({ hasForks }) => hasForks),
    hasSideChats: known.some(({ hasSideChats }) => hasSideChats),
    /**
     * What to hand back when the thread or project is deleted. One that the computer didn't name is
     * gone already, and if it isn't, the computer refuses the empty answer.
     */
    eraseOf: (environmentId: EnvironmentId, id: string) => ({
      confirmed: confirmed.get(`${environmentId}:${id}`) ?? "",
    }),
  };
}

/** Where words stay after erasing. Forks count unless the server said that there are none. */
export const copiesStay = (hasForks: boolean | undefined) =>
  `Copies stay in ${hasForks === false ? "" : "forks, in "}backups of the database, and in Claude's or Codex's own files.`;

/** What is erased, with the side chats that go along. They count unless the server said no. */
export const erasedParts = (what: string, their: "its" | "their", hasSideChats?: boolean) =>
  hasSideChats === false
    ? `${what} and ${their} messages are erased`
    : `${what}, ${hasSideChats ? `${their} side chats` : "any side chats"} and all messages are erased`;

/** The question before deleting threads. */
export function threadDeletionQuestion(deletion: {
  readonly what: "thread" | "side chat";
  /** The name of a single one. */
  readonly title?: string;
  /** For each thread whether its computer erases messages; an older one only hides them. */
  readonly erases: ReadonlyArray<boolean>;
  /** Undefined while the server hasn't said. */
  readonly hasForks?: boolean;
  readonly hasSideChats?: boolean;
  /** Side chats came or went while the person was asked, so this is the next question. */
  readonly asksAgain?: boolean;
}): DeletionQuestion {
  const { what, title, erases } = deletion;
  // A side chat rarely has any, so without an answer none are named.
  const hasSideChats = deletion.hasSideChats ?? (what === "side chat" ? false : undefined);
  const count = erases.length;
  const older = erases.filter((erased) => !erased).length;
  const isOne = count === 1;
  const name = isOne ? `${what} "${title ?? "this thread"}"` : `${count} threads`;
  if (older === count)
    return {
      title: `Delete ${name}?`,
      text: isOne
        ? `This removes the ${what} from ${PRODUCT_NAME}, and you can't bring it back. Its messages stay in the database on the computer it ran on.`
        : `This removes the threads from ${PRODUCT_NAME}, and you can't bring them back. Their messages stay in the database on the computer they ran on.`,
      confirmLabel: "Delete",
    };
  return {
    title: isOne ? `Delete "${title ?? "this thread"}" for good?` : `Delete ${name} for good?`,
    text: `${deletion.asksAgain ? "The side chats have changed since you were asked.\n" : ""}${
      isOne
        ? `${erasedParts(`The ${what}`, "its", hasSideChats)}. You can't bring them back.`
        : older === 0
          ? `${erasedParts("The threads", "their", hasSideChats)}. You can't bring them back.`
          : `${erasedParts("The threads", "their", hasSideChats)}, except for ${older} on a computer with an older ${PRODUCT_NAME}: there the messages stay in the database. You can't bring any of them back.`
    }`,
    note: copiesStay(deletion.hasForks),
    confirmLabel: "Delete for good",
  };
}
