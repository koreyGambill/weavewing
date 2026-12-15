import {
  EnvironmentId,
  ProjectId,
  type RepositoryIdentity,
  SourceControlProviderKind,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  filterPickerPullRequests,
  pickedPullRequestFromReference,
} from "./pullRequestPicker.logic";

const local = EnvironmentId.make("local");
const project = (id: string, owner: string, name: string) => ({
  id: ProjectId.make(id),
  environmentId: local,
  repositoryIdentity: {
    canonicalKey: `github.com/${owner}/${name}`,
    provider: SourceControlProviderKind.make("github"),
    displayName: `${owner}/${name}`,
    owner,
    name,
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: `https://github.com/${owner}/${name}`,
    },
  } satisfies RepositoryIdentity,
});
const app = project("app", "acme", "app");
const tools = project("tools", "acme", "tools");

describe("pickedPullRequestFromReference", () => {
  const pick = (reference: string) =>
    pickedPullRequestFromReference({
      reference,
      environmentId: local,
      projectId: app.id,
      projects: [app, tools],
    });

  it("reads a bare or hashed number against the thread's project", () => {
    for (const reference of ["42", "#42"]) {
      expect(pick(reference)).toEqual({
        target: {
          projectId: app.id,
          host: "github.com",
          repository: "acme/app",
          number: 42,
          url: "https://github.com/acme/app/pull/42",
        },
      });
    }
  });

  it("opens a pasted URL under the project that owns its repository", () => {
    expect(pick("https://github.com/acme/tools/pull/9")).toMatchObject({
      target: { projectId: tools.id, repository: "acme/tools", number: 9 },
    });
  });

  it("reports a URL no project can read, and leaves plain search text alone", () => {
    expect(pick("https://gitlab.example.com/acme/app/-/merge_requests/3")).toHaveProperty("error");
    expect(pick("fix flaky test")).toBeNull();
  });
});

describe("filterPickerPullRequests", () => {
  const entries = [
    {
      number: 12,
      title: "Fix the flaky cache test",
      author: { login: "octo", name: "Octo Cat", avatarUrl: null },
      headBranch: "fix/cache",
    },
    { number: 130, title: "Add a diff toolbar", author: null, headBranch: "feat/toolbar" },
  ];

  it.each([
    ["#12", [12]],
    ["flaky cache", [12]],
    ["Octo", [12]],
    ["toolbar", [130]],
    ["", [12, 130]],
    ["nothing matches", []],
  ])("matches %j by number, title, author or branch", (query, numbers) => {
    expect(filterPickerPullRequests(entries, query).map((entry) => entry.number)).toEqual(numbers);
  });
});
