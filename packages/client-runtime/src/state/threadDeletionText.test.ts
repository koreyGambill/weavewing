import { describe, expect, it } from "vite-plus/test";

import { planProjectRemoval } from "./projectRemoval.ts";
import { threadDeletionText } from "./threadDeletionText.ts";

describe("what deleting threads says", () => {
  it("promises erasing only for computers that do it", () => {
    expect(threadDeletionText("thread", [true])).toMatch(
      /^This erases the thread and its messages for good\. .*Backups of the database/,
    );
    expect(threadDeletionText("thread", [false])).toContain("Its messages stay in the database");
    expect(threadDeletionText("threads", [true, true])).not.toContain("stay in the database");
    expect(threadDeletionText("threads", [true, false, false])).toContain(
      "except for 2 on a computer with an older Weavewing",
    );
    expect(threadDeletionText("threads", [false, false])).not.toContain("erases");
  });

  it("says the same for the threads of a project", () => {
    const message = (erases: ReadonlyArray<boolean>) =>
      planProjectRemoval({
        members: erases.map((erased, index) => ({
          id: `project-${index}` as never,
          environmentId: `computer-${index}` as never,
          title: "Repo",
          workspaceRoot: "/work/repo",
          erases: erased,
        })),
        groupMemberCount: erases.length,
        hasOtherMembers: false,
        displayName: "Repo",
        threads: [],
        unloadedThreadCount: 3,
      }).confirmationMessage;
    expect(message([true])).toContain("delete its 3 threads?");
    expect(message([true])).toContain("their messages are erased for good. Forks keep");
    expect(message([true, false])).toContain("except on computers with an older Weavewing");
    expect(message([false])).toContain("Their messages stay in the database");
    expect(message([false])).not.toContain("erased");
  });
});
