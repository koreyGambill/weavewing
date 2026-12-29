import * as AzureDevOps from "@weave/source-control-azure-devops/shared/definition";
import * as Bitbucket from "@weave/source-control-bitbucket/shared/definition";
import { makeSourceControlDefinitionRegistry } from "@weave/source-control-core/shared/definition";
import * as CursorOrigin from "@weave/source-control-cursor-origin/shared/definition";
import * as Forgejo from "@weave/source-control-forgejo/shared/definition";
import * as GitCafe from "@weave/source-control-gitcafe/shared/definition";
import * as GitHub from "@weave/source-control-github/shared/definition";
import * as GitLab from "@weave/source-control-gitlab/shared/definition";

export { canonicalizePullRequestUrl as canonicalizeGitCafePullRequestUrl } from "@weave/source-control-gitcafe/shared/definition";

/**
 * GitHub comes first to preserve the client default for repositories with an unknown host.
 * GitCafe and Cursor Origin claim URLs first because GitHub and Forgejo accept the same routes on
 * any hostname.
 * Remote recognition needs its own order because host labels can overlap (`gitea.github.example`).
 */
export const builtInSourceControlDefinitions = makeSourceControlDefinitionRegistry(
  [
    GitHub.definition,
    CursorOrigin.definition,
    GitLab.definition,
    GitCafe.definition,
    Forgejo.definition,
    Bitbucket.definition,
    AzureDevOps.definition,
  ],
  {
    claimChangeRequestUrlsFirst: [
      GitCafe.definition.kind,
      CursorOrigin.definition.kind,
      AzureDevOps.definition.kind,
    ],
    recognizeRemotesIn: [
      GitCafe.definition.kind,
      CursorOrigin.definition.kind,
      Forgejo.definition.kind,
      GitHub.definition.kind,
      GitLab.definition.kind,
      AzureDevOps.definition.kind,
      Bitbucket.definition.kind,
    ],
  },
);

/** Up to the number, as a message can run its own punctuation or a deeper page on after it. */
const CHANGE_REQUEST_ADDRESS =
  /^https?:\/\/\S+?\/(?:pull|pulls|merge_requests|pull-requests|pullrequest)\/\d+/i;

/**
 * The pull or merge request an address belongs to on any known host, whichever of its pages or
 * spellings it is. `key` is the same for all of them; `url` is the address of the request itself.
 */
export function changeRequestIdentity(address: string): {
  readonly key: string;
  readonly url: string;
  readonly host: string;
  readonly repository: string;
  readonly number: number;
} | null {
  const url = CHANGE_REQUEST_ADDRESS.exec(address)?.[0];
  if (url === undefined) return null;
  const link = builtInSourceControlDefinitions.parseChangeRequestUrl(url)?.link;
  if (!link) return null;
  const { host, repository, number } = link;
  return { key: `${host}/${repository}#${number}`.toLowerCase(), url, host, repository, number };
}
