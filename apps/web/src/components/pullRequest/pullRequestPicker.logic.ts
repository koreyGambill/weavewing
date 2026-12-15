import type {
  EnvironmentId,
  ProjectId,
  PullRequestActor,
  RepositoryIdentity,
} from "@weave/contracts";
import { resolveChangeRequestLinkTarget } from "@weave/client-runtime/change-request-links";
import {
  pullRequestLinkProject,
  resolveLinkPullRequestInput,
} from "@weave/client-runtime/pull-request-link-input";

interface PickerProject {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
}

export interface PickedPullRequest {
  readonly projectId: ProjectId;
  readonly host?: string;
  readonly repository: string;
  readonly number: number;
  readonly url: string;
}

/**
 * The pull request a pasted URL or number names, read against the thread's project first. Null
 * when the text is not a reference at all, so the picker can treat it as a search instead.
 */
export function pickedPullRequestFromReference(input: {
  readonly reference: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly projects: ReadonlyArray<PickerProject>;
}): { readonly target: PickedPullRequest } | { readonly error: string } | null {
  const own = input.projects.find(
    (project) => project.environmentId === input.environmentId && project.id === input.projectId,
  );
  const targetFor = (url: string) =>
    resolveChangeRequestLinkTarget({
      url,
      projects: input.projects,
      configLoaded: () => true,
      environmentId: input.environmentId,
      projectId: input.projectId ?? undefined,
      lendHostProject: true,
    });
  const resolved = resolveLinkPullRequestInput({
    reference: input.reference,
    project: pullRequestLinkProject(own?.repositoryIdentity),
    hasProject: (link) => targetFor(link.url) !== null,
  });
  if (resolved === null || "error" in resolved) return resolved;
  const target = targetFor(resolved.link.url);
  if (target === null) return { error: "No project here can read that pull request." };
  return {
    target: {
      projectId: target.project.id,
      ...(target.host === undefined ? {} : { host: target.host }),
      repository: target.repository,
      number: target.number,
      url: resolved.link.url,
    },
  };
}

interface SearchablePullRequest {
  readonly number: number;
  readonly title: string;
  readonly author: PullRequestActor | null;
  readonly headBranch: string;
}

/** Pull requests whose number, title, author or branch contain every word of `query`. */
export function filterPickerPullRequests<T extends SearchablePullRequest>(
  entries: ReadonlyArray<T>,
  query: string,
): ReadonlyArray<T> {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return entries;
  return entries.filter((entry) => {
    const text = [
      `#${entry.number}`,
      entry.title,
      entry.author?.login ?? "",
      entry.author?.name ?? "",
      entry.headBranch,
    ]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
