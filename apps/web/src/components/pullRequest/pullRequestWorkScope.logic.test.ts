import { EnvironmentId, ProjectId, ThreadId, type ThreadPullRequestLink } from "@weave/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  PULL_REQUESTS_PANEL_REF,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "../../rightPanelStore";
import { provideSideAreaContext, useToolSidebarStore } from "../../toolSidebarStore";
import { openPullRequestInWork } from "./openPullRequestInWork";
import {
  pullRequestWorkChains,
  pullRequestWorkListScope,
  pullRequestWorkPanelRef,
  pullRequestWorkOwner,
} from "./pullRequestWorkScope.logic";

describe("Work pull request list reads", () => {
  const environmentId = EnvironmentId.make("thread-environment");
  const thread = { environmentId, threadId: ThreadId.make("thread") };
  const projectId = ProjectId.make("project");
  const otherEnvironmentId = EnvironmentId.make("other-environment");
  const queries = [{ environmentId }, { environmentId: otherEnvironmentId }];

  it("uses the selection when unlocked and recovers the owner of a closed Work tab", () => {
    const undo = provideSideAreaContext(() => ({ route: thread, selected: thread }));
    using _dispatch = vi
      .spyOn(useToolSidebarStore.getState(), "dispatch")
      .mockImplementation(() => {});
    const previous = useToolSidebarStore.getState();
    useToolSidebarStore.setState({ locked: null, open: true });
    try {
      openPullRequestInWork({ environmentId, projectId, repository: "owner/repo", number: 71 });
      const board = pullRequestWorkPanelRef(PULL_REQUESTS_PANEL_REF, thread);
      expect(
        selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, board),
      ).toMatchObject({ number: 71 });
      expect(pullRequestWorkOwner(board)).toEqual(thread);
      expect(pullRequestWorkOwner(PULL_REQUESTS_PANEL_REF)).toBeNull();
      expect(pullRequestWorkOwner(thread)).toBeNull();
    } finally {
      undo();
      useToolSidebarStore.setState(previous);
    }
  });
  it("opens explicit details in the current Work scope and keeps them there across thread switches", () => {
    const other = { ...thread, threadId: ThreadId.make("other") };
    const selected = (subject: typeof thread | null) =>
      selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        pullRequestWorkPanelRef(PULL_REQUESTS_PANEL_REF, subject),
      );
    const target = { environmentId, projectId, repository: "owner/repo", number: 1 };
    const revealUrl = "https://github.com/owner/repo/pull/2#issuecomment-42";
    using _dispatch = vi
      .spyOn(useToolSidebarStore.getState(), "dispatch")
      .mockImplementation(() => {});
    useToolSidebarStore.setState({ locked: null });
    openPullRequestInWork(target);
    useToolSidebarStore.setState({ locked: thread });
    openPullRequestInWork({ ...target, number: 2, revealUrl });
    expect(selected(thread)).toMatchObject({ number: 2, revealUrl });
    useToolSidebarStore.setState({ locked: other });
    openPullRequestInWork();
    expect(selected(other)).toBeNull();
    expect(selected(null)).toMatchObject({ number: 1 });
    openPullRequestInWork({ ...target, number: 3 });
    const selectedOther = selected(other);
    expect(selectedOther).toMatchObject({ number: 3 });
    useRightPanelStore
      .getState()
      .closeSurface(pullRequestWorkPanelRef(PULL_REQUESTS_PANEL_REF, other), selectedOther!.id);
    expect(selected(other)).toBeNull();
    expect(selected(thread)).toMatchObject({ number: 2, revealUrl });
  });

  it("keeps the current PR's automatic stack layer and excludes unrelated links in the same repo", () => {
    const link = (
      number: number,
      headBranch: string,
      baseBranch: string,
    ): ThreadPullRequestLink => ({
      host: "github.com",
      repository: "owner/repo",
      number,
      url: `https://github.com/owner/repo/pull/${number}`,
      source: number === 2 ? "stack" : "manual",
      linkedAt: `2026-01-01T00:00:0${number}.000Z`,
      snapshot: {
        state: "open",
        title: "Change",
        headBranch,
        baseBranch,
        isDraft: false,
        updatedAt: "2026-01-01T00:00:00.000Z",
        syncedAt: "2026-01-01T00:00:00.000Z",
      },
      stack: null,
    });
    const links = [link(1, "unrelated", "main"), link(2, "base", "main"), link(3, "top", "base")];
    expect(
      pullRequestWorkChains(links).map((chain) => chain.layers.map(({ number }) => number)),
    ).toEqual([[2, 3]]);
  });

  it("keeps the global list and fetches only the thread project on request", () => {
    expect(pullRequestWorkListScope(null, false, undefined, queries)).toEqual(queries);
    expect(pullRequestWorkListScope(thread, false, projectId, queries)).toEqual([]);
    expect(pullRequestWorkListScope(thread, true, undefined, queries)).toEqual([]);
    expect(pullRequestWorkListScope(thread, true, projectId, queries)).toEqual([
      { environmentId, projectIds: [projectId] },
    ]);
    expect(
      pullRequestWorkListScope(thread, true, projectId, [{ environmentId: otherEnvironmentId }]),
    ).toEqual([]);
  });
});
