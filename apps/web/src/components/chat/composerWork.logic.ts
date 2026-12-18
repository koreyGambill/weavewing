import type { OrchestrationV2ThreadShell, ScopedThreadRef } from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { sourceControlClients } from "@weave/client-runtime/source-control-clients";

type WorkThreadShell = Pick<ScopedThreadRef, "environmentId"> &
  Pick<OrchestrationV2ThreadShell, "id"> & {
    readonly delegatedFrom: ScopedThreadRef | null | undefined;
    readonly lineage: Pick<
      OrchestrationV2ThreadShell["lineage"],
      "parentThreadId" | "relationshipToParent" | "sideChat"
    >;
  };

export function composerWorkThreads(
  root: ScopedThreadRef,
  shells: ReadonlyArray<WorkThreadShell>,
  namedDelegates: ReadonlyArray<ScopedThreadRef>,
): ReadonlyArray<ScopedThreadRef> {
  const children = new Map<string, ScopedThreadRef[]>();
  for (const shell of shells) {
    const { parentThreadId, relationshipToParent } = shell.lineage;
    const parent =
      shell.delegatedFrom ??
      (relationshipToParent === "subagent" &&
      shell.lineage.sideChat !== true &&
      parentThreadId !== null
        ? { environmentId: shell.environmentId, threadId: parentThreadId }
        : null);
    if (parent === null) continue;
    const key = scopedThreadKey(parent);
    const child = { environmentId: shell.environmentId, threadId: shell.id };
    const siblings = children.get(key);
    if (siblings) siblings.push(child);
    else children.set(key, [child]);
  }
  const threads = new Map([[scopedThreadKey(root), root]]);
  for (const ref of namedDelegates) threads.set(scopedThreadKey(ref), ref);
  for (const key of threads.keys()) {
    for (const child of children.get(key) ?? []) threads.set(scopedThreadKey(child), child);
  }
  return [...threads.values()];
}

interface ComposerWorkPullRequestCandidate {
  readonly url: string;
  readonly thread: ScopedThreadRef;
  readonly title?: string | undefined;
  readonly state?: string | undefined;
  readonly linked?: boolean | undefined;
}

interface ComposerWorkPullRequest extends ComposerWorkPullRequestCandidate {
  readonly key: string;
  readonly label: string;
  readonly search: string;
}

export function mergeComposerWorkPullRequests(
  candidates: ReadonlyArray<ComposerWorkPullRequestCandidate>,
): ReadonlyArray<ComposerWorkPullRequest> {
  const rows = new Map<string, ComposerWorkPullRequest>();
  for (const candidate of candidates) {
    const { url } = candidate;
    const parsed = sourceControlClients.parseChangeRequestUrl(url)?.link;
    if (!parsed) continue;
    const label = `${parsed.repository}#${parsed.number}`;
    const key = `${parsed.authority ?? parsed.host}/${label}`.toLowerCase();
    const previous = rows.get(key);
    const title = previous?.title ?? candidate.title;
    const state = previous?.state ?? candidate.state;
    const linked = previous?.linked || candidate.linked;
    rows.set(key, {
      ...(previous ?? candidate),
      key,
      label,
      title,
      state,
      linked,
      search: [key, `#${parsed.number}`, title, state ?? (linked ? "linked" : "mentioned")]
        .join(" ")
        .toLowerCase(),
    });
  }
  return [...rows.values()];
}
