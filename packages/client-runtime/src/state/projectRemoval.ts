import { isListedThreadLineage, ProjectMutationError } from "@weave/contracts";
import * as Schema from "effect/Schema";

import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import { PRODUCT_NAME } from "../productName.ts";
import { copiesStay, type DeletionQuestion, erasedParts } from "./threadDeletionText.ts";

/** A path as people write it, with `~` for the home folder. */
const readablePath = (path: string) => path.replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/u, "~");

const isProjectMutationError = Schema.is(ProjectMutationError);

/** Whether the server deleted nothing because other threads are there now than were confirmed. */
export const needsAnotherQuestion = (error: unknown) =>
  isProjectMutationError(error) && error.reason === "threads-changed";

export function planProjectRemoval<
  Thread extends Pick<EnvironmentThreadShell, "environmentId" | "projectId" | "lineage">,
>(options: {
  readonly members: ReadonlyArray<
    Pick<EnvironmentProject, "id" | "environmentId" | "title" | "workspaceRoot"> & {
      /** Only where there are several computers. */
      readonly environmentLabel?: string | null;
      /** Its computer erases the messages of threads that are deleted with the project. */
      readonly erases?: boolean;
    }
  >;
  readonly groupMemberCount: number;
  readonly hasOtherMembers: boolean;
  readonly displayName: string;
  readonly threads: ReadonlyArray<Thread>;
  /** The members' threads this client does not hold: older settled threads its shell left out. */
  readonly unloadedThreadCount?: number;
  /** What the servers will really erase, archived threads too. Missing if one can't say. */
  readonly preview?: {
    readonly threadCount: number;
    readonly hasForks: boolean;
    readonly hasSideChats: boolean;
  };
  /** The threads changed while the person was asked, so this is the next question. */
  readonly asksAgain?: boolean;
}): DeletionQuestion & {
  readonly projectThreads: ReadonlyArray<Thread>;
  readonly isWholeGroup: boolean;
  readonly targetKind: "checkout" | "project";
} {
  const { members, groupMemberCount, hasOtherMembers, displayName, threads, preview } = options;
  const memberKeys = new Set(members.map((member) => `${member.environmentId}:${member.id}`));
  const projectThreads = threads.filter((thread) =>
    memberKeys.has(`${thread.environmentId}:${thread.projectId}`),
  );
  // Side chats and subagents go with their parent but never show in thread lists.
  const knownCount =
    projectThreads.filter((thread) => isListedThreadLineage(thread.lineage)).length +
    (options.unloadedThreadCount ?? 0);
  const older = members.filter((member) => member.erases !== true).length;
  // Archived threads are missing in what the app knows, so without an answer it names no number.
  const threadCount = preview?.threadCount ?? (older === members.length ? knownCount : null);
  const isWholeGroup = members.length === groupMemberCount;
  const isWhole = isWholeGroup && !hasOtherMembers;
  const targetKind = isWhole ? "project" : "checkout";
  const only = members.length === 1 ? members[0]! : null;
  const place = only?.environmentLabel ? ` on ${only.environmentLabel}` : "";
  const name = `${isWhole ? "" : "the checkout "}"${only?.title ?? displayName}"${place}`;
  const verb = older === members.length ? "delete" : "erase";
  const which =
    threadCount === null
      ? ` and ${verb} all its threads`
      : threadCount === 0
        ? ""
        : ` and ${verb} its ${threadCount} thread${threadCount === 1 ? "" : "s"}`;
  const erased = erasedParts("The threads", "their", preview?.hasSideChats);
  const fate =
    older === members.length
      ? `${threadCount === 0 ? "Any archived threads" : "The threads, archived ones too,"} are removed from ${PRODUCT_NAME}. Their messages stay in the database on the computer they ran on. You can't bring them back.`
      : threadCount === 0
        ? null
        : older === 0
          ? `${erased}, archived ones too. You can't bring them back.`
          : `${erased}, archived ones too, except on computers with an older ${PRODUCT_NAME}: there the messages stay in the database. You can't bring any of them back.`;
  const files =
    only !== null && threadCount !== 0
      ? `Your files in ${readablePath(only.workspaceRoot)} stay as they are.`
      : "Your files stay as they are.";
  return {
    title: `Remove ${name}${which}?`,
    text: [
      options.asksAgain ? "The threads have changed since you were asked." : null,
      fate,
      `${files}${isWhole ? "" : " Other checkouts of this project stay, too."}`,
    ]
      .filter((line) => line !== null)
      .join("\n"),
    ...(verb === "erase" && threadCount !== 0 ? { note: copiesStay(preview?.hasForks) } : {}),
    confirmLabel: `Remove ${targetKind}`,
    projectThreads,
    isWholeGroup,
    targetKind,
  };
}
