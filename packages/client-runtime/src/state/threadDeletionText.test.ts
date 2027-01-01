import { CommandId, ProjectMutationError } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { planProjectRemoval } from "./projectRemoval.ts";
import {
  type ProjectAsksAgain,
  projectAsksAgain,
  threadDeletionQuestion,
} from "./threadDeletionText.ts";

describe("the question before deleting threads", () => {
  it("says what is erased, and more quietly where copies stay", () => {
    expect(
      threadDeletionQuestion({
        what: "thread",
        title: "Roses",
        erases: [true],
        hasForks: false,
        hasSideChats: false,
      }),
    ).toEqual({
      title: 'Delete "Roses" for good?',
      text: "The thread and its messages are erased. You can't bring them back.",
      note: "Copies stay in backups of the database, and in Claude's or Codex's own files.",
      confirmLabel: "Delete for good",
    });
    expect(threadDeletionQuestion({ what: "side chat", erases: [true] }).text).toMatch(
      /^The side chat and its messages are erased/,
    );
  });

  it("names side chats that go along", () => {
    const text = (count: number, hasSideChats?: boolean) =>
      threadDeletionQuestion({
        what: "thread",
        erases: Array.from({ length: count }, () => true),
        ...(hasSideChats === undefined ? {} : { hasSideChats }),
      }).text;
    expect(text(1, true)).toMatch(/^The thread, its side chats and all messages are erased\./);
    expect(text(2, true)).toMatch(/^The threads, their side chats and all messages are erased\./);
    expect(text(2, false)).toMatch(/^The threads and their messages are erased\./);
    // Nobody said whether there are any.
    expect(text(1)).toMatch(/^The thread, any side chats and all messages are erased\./);
  });

  it.each([true, undefined])("mentions forks unless there are none: %s", (hasForks) => {
    const { note } = threadDeletionQuestion({
      what: "thread",
      erases: [true],
      ...(hasForks === undefined ? {} : { hasForks }),
    });
    expect(note).toMatch(/^Copies stay in forks, in backups/);
  });

  it("promises erasing only for computers that do it", () => {
    const some = threadDeletionQuestion({ what: "thread", erases: [true, false, false] });
    expect(some.title).toBe("Delete 3 threads for good?");
    expect(some.text).toContain("except for 2 on a computer with an older Weavewing");
    const none = threadDeletionQuestion({ what: "thread", title: "Roses", erases: [false] });
    expect(none).toMatchObject({ title: 'Delete thread "Roses"?', confirmLabel: "Delete" });
    expect(none.text).toContain("Its messages stay in the database");
    expect(none.note).toBeUndefined();
  });
});

describe("the question before removing a project", () => {
  const ask = (
    erases: ReadonlyArray<boolean>,
    preview?: {
      readonly threadCount: number;
      readonly hasForks: boolean;
      readonly hasSideChats?: boolean;
      readonly hasSubagents?: boolean;
    },
    environmentLabel: string | null = null,
    asksAgain: ProjectAsksAgain | null = null,
  ) =>
    planProjectRemoval({
      members: erases.map((erased, index) => ({
        id: `project-${index}` as never,
        environmentId: `computer-${index}` as never,
        title: "Shed",
        workspaceRoot: "/home/me/code/shed",
        environmentLabel,
        erases: erased,
      })),
      groupMemberCount: erases.length,
      hasOtherMembers: false,
      displayName: "Shed",
      threads: [],
      unloadedThreadCount: 2,
      ...(preview === undefined
        ? {}
        : { preview: { hasSideChats: false, hasSubagents: false, ...preview } }),
      asksAgain,
    });

  it("gives the server's number, which counts archived threads, and keeps the files", () => {
    expect(ask([true], { threadCount: 3, hasForks: false })).toMatchObject({
      title: 'Remove "Shed" and erase its 3 threads?',
      text: "The threads and their messages are erased, archived ones too. You can't bring them back.\nYour files in ~/code/shed stay as they are.",
      note: expect.not.stringContaining("forks"),
      confirmLabel: "Remove project",
    });
    expect(ask([true], { threadCount: 3, hasForks: false, hasSideChats: true }).text).toMatch(
      /^The threads, their side chats and all messages are erased, archived ones too\./,
    );
    expect(ask([true], { threadCount: 1, hasForks: true }, "WSL").title).toBe(
      'Remove "Shed" on WSL and erase its 1 thread?',
    );
  });

  it("names no number that it doesn't know", () => {
    expect(ask([true, false]).title).toBe('Remove "Shed" and erase all its threads?');
  });

  it("says why it comes a second time", () => {
    const preview = { threadCount: 4, hasForks: false };
    const text = "The threads have changed since you were asked.";
    expect(ask([true], preview).text).not.toContain(text);
    const refused = (confirmedAreDeleted?: boolean) =>
      projectAsksAgain(
        new ProjectMutationError({
          commandId: CommandId.make("remove"),
          message: "The project stays.",
          reason: "threads-changed",
          ...(confirmedAreDeleted === undefined ? {} : { confirmedAreDeleted }),
        }),
      );
    // An older server says nothing about it, and it deleted nothing.
    for (const before of [undefined, false]) {
      const question = ask([true], preview, null, refused(before));
      expect(question.title).toBe('Remove "Shed" and erase its 4 threads?');
      expect(question.text.split("\n")[0]).toBe(text);
    }
    expect(ask([true], preview, null, refused(true)).text.split("\n")[0]).toBe(
      "Another thread was added meanwhile, so the project stays. The threads you confirmed are deleted.",
    );
    expect(projectAsksAgain(new Error("The disk is full."))).toBeNull();
  });

  it("asks briefly without threads", () => {
    const question = ask([true], { threadCount: 0, hasForks: false });
    expect(question).toMatchObject({
      title: 'Remove "Shed"?',
      text: "Your files stay as they are.",
    });
    expect(question.note).toBeUndefined();
  });

  it("names subagents that go along", () => {
    const text = (hasSideChats: boolean) =>
      ask([true], { threadCount: 2, hasForks: false, hasSideChats, hasSubagents: true }).text;
    expect(text(false)).toMatch(/^The threads, their subagents and all messages are erased, /);
    expect(text(true)).toMatch(
      /^The threads, their side chats, subagents and all messages are erased, /,
    );
  });

  it.each([
    { hasSideChats: false, hasSubagents: true, left: "subagents" },
    { hasSideChats: true, hasSubagents: false, left: "side chats" },
    { hasSideChats: true, hasSubagents: true, left: "side chats and subagents" },
  ])("says that $left of deleted threads go, although it lists no thread", ({ left, ...goes }) => {
    const question = ask([true], { threadCount: 0, hasForks: false, ...goes });
    expect(question.title).toBe('Remove "Shed"?');
    expect(question.text).toBe(
      `It lists no threads, but ${left} of deleted ones are left. They and their messages are erased. You can't bring them back.\nYour files stay as they are.`,
    );
    expect(question.note).toMatch(/^Copies stay in/);
  });

  it("says that an older computer keeps the messages", () => {
    const question = ask([false]);
    expect(question.title).toBe('Remove "Shed" and delete its 2 threads?');
    expect(question.text).toContain("Their messages stay in the database");
    expect(question.note).toBeUndefined();
  });
});
