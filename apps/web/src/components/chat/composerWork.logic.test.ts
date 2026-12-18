import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { composerWorkThreads, mergeComposerWorkPullRequests } from "./composerWork.logic";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const thread = (id: string, environmentId = local): ScopedThreadRef => ({
  environmentId,
  threadId: ThreadId.make(id),
});

describe("composer Work scope", () => {
  it("includes nested and remote delegates and excludes sibling and side chats", () => {
    const root = thread("root");
    const child = thread("child");
    const nested = thread("nested", remote);
    const archived = thread("archived");
    const named = [archived, child];
    const shells = [
      {
        ...child,
        id: child.threadId,
        lineage: { parentThreadId: root.threadId, relationshipToParent: "subagent" },
        delegatedFrom: null,
      },
      {
        ...nested,
        id: nested.threadId,
        lineage: { parentThreadId: null, relationshipToParent: null },
        delegatedFrom: child,
      },
      {
        ...thread("side-chat"),
        id: ThreadId.make("side-chat"),
        lineage: {
          parentThreadId: root.threadId,
          relationshipToParent: "subagent",
          sideChat: true,
        },
        delegatedFrom: null,
      },
      {
        ...thread("sibling"),
        id: ThreadId.make("sibling"),
        lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "subagent" },
        delegatedFrom: null,
      },
    ] as const;

    expect(composerWorkThreads(root, shells, named)).toEqual([root, archived, child, nested]);
  });
});

describe("composer Work pull requests", () => {
  it("deduplicates known and mentioned PRs by repository and number while keeping their details", () => {
    const root = thread("root");
    const child = thread("child", remote);
    const main = "https://github.com/acme/widget/pull/42";
    const other = "https://github.com/acme/gadget/pull/42";
    expect(
      mergeComposerWorkPullRequests([
        { url: main, thread: root },
        {
          url: "https://github.com/ACME/Widget/pull/42/files#diff",
          title: "Fix widget",
          state: "open",
          thread: child,
        },
        { url: other, thread: child },
        { url: "https://github.com/acme/widget/issues/42", thread: root },
      ]).map(({ label, title, state, url, thread }) => ({ label, title, state, url, thread })),
    ).toEqual([
      { label: "acme/widget#42", title: "Fix widget", state: "open", url: main, thread: root },
      { label: "acme/gadget#42", title: undefined, state: undefined, url: other, thread: child },
    ]);
  });
});
