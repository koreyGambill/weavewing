import { EnvironmentId, ProjectId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import { pullRequestWorkListScope } from "./pullRequestWorkScope.logic";

describe("Work pull request list reads", () => {
  const environmentId = EnvironmentId.make("thread-environment");
  const thread = { environmentId, threadId: ThreadId.make("thread") };
  const projectId = ProjectId.make("project");
  const otherEnvironmentId = EnvironmentId.make("other-environment");
  const queries = [{ environmentId }, { environmentId: otherEnvironmentId }];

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
