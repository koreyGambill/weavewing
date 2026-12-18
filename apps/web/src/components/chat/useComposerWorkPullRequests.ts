import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  type ScopedThreadRef,
  type VcsStatusResult,
  type XwingEnvironmentSummary,
} from "@weave/contracts";
import { parseScopedThreadKey, scopedThreadKey } from "@weave/client-runtime/environment";
import { messageWebLinks } from "@weave/shared/workspaceMarks";
import { visibleThreadPullRequests } from "@weave/shared/threadPullRequests";
import { AsyncResult, Atom } from "effect/reactivity";

import {
  useQuietThreadProjection,
  useQuietThreadShells,
  useThreadLinkableMessages,
} from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentsWithScope } from "~/state/session";
import { threadMarksGet } from "~/state/threadMarks";
import { composerWorkThreads, mergeComposerWorkPullRequests } from "./composerWork.logic";

const INDEX_THREAD_LIMIT = 8;
const LOADED_MESSAGE_LIMIT = 150;

const workMentionPagesAtom = Atom.family((keys: string) => {
  const threads = keys.split("\n").flatMap((key) => parseScopedThreadKey(key) ?? []);
  return Atom.make((get) =>
    threads.map((ref, index) => {
      const config = get(serverEnvironment.configValueAtom(ref.environmentId));
      const supported = config?.environment.capabilities.linksIndex === true;
      const allowed = get(orchestrationEnvironment.linksSearch.permissionAtom(ref.environmentId));
      const result =
        supported && allowed
          ? get(
              orchestrationEnvironment.linksSearch({
                environmentId: ref.environmentId,
                input: {
                  scope: { _tag: "thread", threadId: ref.threadId },
                  kinds: ["github", "web"],
                  order: "newest",
                  limit: index === 0 ? 150 : 25,
                },
              }),
            )
          : null;
      const page = result === null ? null : AsyncResult.getOrElse(result, () => null);
      return {
        mentions: page?.entries.map(({ target }) => ({ url: target, thread: ref })) ?? [],
        loading:
          config === null || (result !== null && (result.waiting || result._tag === "Initial")),
        incomplete:
          result === null ||
          result._tag === "Failure" ||
          page?.indexing === true ||
          page?.nextCursor != null,
      };
    }),
  ).pipe(Atom.setIdleTTL(0));
});

export function useComposerWorkPullRequests(
  threadRef: ScopedThreadRef | null,
  branchPullRequest: VcsStatusResult["pr"],
  environments: ReadonlyArray<XwingEnvironmentSummary>,
) {
  const shells = useQuietThreadShells();
  const subagents = useQuietThreadProjection(threadRef)?.projection.subagents ?? [];
  const messages = useThreadLinkableMessages(threadRef);
  const named: ScopedThreadRef[] = [];
  if (threadRef !== null) {
    for (const agent of subagents) {
      if (agent.childThreadId !== null)
        named.push({ environmentId: threadRef.environmentId, threadId: agent.childThreadId });
      if (agent.remoteChild) named.push(agent.remoteChild);
      for (const workflowAgent of agent.workflow?.agents ?? []) {
        if (workflowAgent.childThreadId !== undefined)
          named.push({
            environmentId: threadRef.environmentId,
            threadId: workflowAgent.childThreadId,
          });
      }
    }
  }
  const threads = threadRef === null ? [] : composerWorkThreads(threadRef, shells, named);
  const permitted = useEnvironmentsWithScope(threads, AuthOrchestrationReadScope);
  const readable = threads.filter((ref) => permitted.has(ref.environmentId));
  const pages = useAtomValue(
    workMentionPagesAtom(readable.slice(0, INDEX_THREAD_LIMIT).map(scopedThreadKey).join("\n")),
  );
  const marks = useEnvironmentQuery(
    threadRef === null
      ? null
      : threadMarksGet({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, supplementalOnly: true },
        }),
  );
  const byThread = new Map(
    shells.map((shell) => [
      scopedThreadKey({ environmentId: shell.environmentId, threadId: shell.id }),
      shell,
    ]),
  );
  const linked = readable.flatMap((ref) => {
    const shell = byThread.get(scopedThreadKey(ref));
    if (!shell) return [];
    return [
      ...visibleThreadPullRequests(shell.pullRequests).map(({ url, snapshot }) => ({
        url,
        title: snapshot?.title,
        state: snapshot?.isDraft && snapshot.state === "open" ? "draft" : snapshot?.state,
        linked: true,
        thread: ref,
      })),
      ...(shell.linkedPullRequest
        ? [{ url: shell.linkedPullRequest.url, linked: true, thread: ref }]
        : []),
      ...(shell.branchPullRequest
        ? [{ url: shell.branchPullRequest.url, linked: true, thread: ref }]
        : []),
    ];
  });
  const branch =
    threadRef && branchPullRequest
      ? [
          {
            url: branchPullRequest.url,
            title: branchPullRequest.title,
            state:
              branchPullRequest.isDraft && branchPullRequest.state === "open"
                ? "draft"
                : branchPullRequest.state,
            linked: true,
            thread: threadRef,
          },
        ]
      : [];
  const loaded =
    threadRef === null
      ? []
      : [
          ...(marks.data ?? []).map(({ url, name, description }) => ({
            url,
            title: name ?? (description || undefined),
            thread: threadRef,
          })),
          ...messages
            .slice(-LOADED_MESSAGE_LIMIT)
            .reverse()
            .flatMap(({ text }) =>
              messageWebLinks(text).map(({ url }) => ({
                url,
                thread: threadRef,
              })),
            ),
        ];
  const environmentPullRequests =
    threadRef === null
      ? []
      : environments.flatMap(
          (environment) =>
            environment.pullRequests?.map(({ value, title }) => ({
              url: value,
              title,
              linked: true,
              thread: threadRef,
            })) ?? [],
        );
  return {
    rows: mergeComposerWorkPullRequests([
      ...linked,
      ...branch,
      ...environmentPullRequests,
      ...loaded,
      ...pages.flatMap(({ mentions }) => mentions),
    ]),
    loading: pages.some((page) => page.loading) || marks.isPending,
    incomplete:
      readable.length < threads.length ||
      readable.length > INDEX_THREAD_LIMIT ||
      pages.some((page) => page.incomplete && !page.loading) ||
      marks.error !== null,
  };
}
