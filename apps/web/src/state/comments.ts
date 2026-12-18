import { useAtomValue } from "@effect/atom-react";
import {
  commentRevisionKey,
  threadCommentViews,
  type CommentView,
} from "@weave/client-runtime/comments";
import { createEnvironmentRpcCommand } from "@weave/client-runtime/state/runtime";
import {
  CommandId,
  WS_METHODS,
  mergeThreadComments,
  type Comment,
  type CommentAnchor,
  type CommentId,
  type EnvironmentId,
  type MessageCommentAnchor,
  type ScopedThreadRef,
} from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { connectionAtomRuntime } from "../connection/runtime";
import { orchestrationEnvironment } from "./orchestration";
import { environmentThreadDetails } from "./threads";
import type { EnvironmentThread } from "@weave/client-runtime/state/shell";
import { useAtomCommand } from "./use-atom-command";

/** Whether this connection may create and answer comments, as opposed to only reading them. */
export function useCanComment(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(
    orchestrationEnvironment.v2.dispatchCommand.permissionAtom(environmentId, {
      type: "comment.create",
    }),
  );
}

const EMPTY_VIEWS: ReadonlyArray<CommentView> = [];
const EMPTY_THREAD = Atom.make(null);

/** A thread's comments as the server sent them, with its bases. */
export function useThreadComments(threadRef: ScopedThreadRef | null) {
  return useAtomValue(
    threadRef === null ? EMPTY_THREAD : environmentThreadDetails.threadAtom(threadRef),
    (thread) =>
      thread === null
        ? undefined
        : mergeThreadComments(thread.projection.comments, thread.projection.diffComments),
  );
}

/** A thread's comments with their exchanges, in comment order. */
export function useThreadCommentViews(
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<CommentView> {
  const comments = useThreadComments(threadRef);
  return comments === undefined ? EMPTY_VIEWS : threadCommentViews(comments);
}

type CommentCommandInput =
  | {
      readonly type: "comment.create";
      readonly anchor: CommentAnchor;
      readonly text: string;
    }
  | { readonly type: "comment-base.rebuild.retry" }
  | {
      readonly type: "comment.reply";
      readonly commentId: CommentId;
      readonly text: string;
      readonly depth: "short" | "deep";
    }
  | {
      readonly type:
        | "comment.resolve"
        | "comment.reopen"
        | "comment.check.retry"
        | "comment.pop-out";
      readonly commentId: CommentId;
    };

/** Sends a comment command for a thread; the result says whether the server accepted it. */
export function useCommentCommand() {
  const dispatch = useAtomCommand(orchestrationEnvironment.v2.dispatchCommand);
  return (threadRef: ScopedThreadRef, input: CommentCommandInput) =>
    dispatch({
      environmentId: threadRef.environmentId,
      input: { ...input, commandId: CommandId.make(randomUUID()), threadId: threadRef.threadId },
    });
}

const warmComments = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "comments:warm",
  tag: WS_METHODS.commentsWarm,
});

/** Gets a quick-answer session ready while the person writes a comment. */
export function useWarmComments() {
  const warm = useAtomCommand(warmComments, { reportFailure: false, reportDefect: false });
  return (threadRef: ScopedThreadRef) =>
    void warm({ environmentId: threadRef.environmentId, input: { threadId: threadRef.threadId } });
}

/** Where a diff comment's card opens: the views that show diffs keep their own cards. */
export type DiffCommentSurfaceKind = "pull-request-code" | "pull-request-guide" | "diff-panel";

/** The comment card that is open, one at a time across the app. */
export const openCommentAtom = Atom.make<{
  readonly threadKey: string;
  readonly commentId: CommentId;
  /** For a diff comment, the view whose card is open. */
  readonly surface?: DiffCommentSurfaceKind;
} | null>(null);

/** The new comment being written, anchored to the selection it was started from. */
export const commentDraftAtom = Atom.make<{
  readonly threadKey: string;
  readonly anchor: MessageCommentAnchor;
  readonly rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
} | null>(null);

const SEEN_REVISIONS_KEY = "weave.comments.seenRevisions";
const SEEN_REVISIONS_MAX = 500;

// Reading localStorage throws where the browser blocks storage; that must not break the page.
function readSeenRevisions(): ReadonlySet<string> {
  try {
    const raw = window.localStorage.getItem(SEEN_REVISIONS_KEY);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((key) => typeof key === "string") : []);
  } catch {
    return new Set();
  }
}

/** Revisions this browser has opened, so their markers and notices clear. Not synced. */
export const seenRevisionsAtom = Atom.make<ReadonlySet<string>>(
  typeof window === "undefined" ? new Set<string>() : readSeenRevisions(),
);

export function markRevisionSeen(
  set: (value: ReadonlySet<string>) => void,
  current: ReadonlySet<string>,
  comment: Comment,
) {
  if (comment.revisedAt === null) return;
  const key = commentRevisionKey(comment);
  if (current.has(key)) return;
  const next = [...current, key].slice(-SEEN_REVISIONS_MAX);
  try {
    window.localStorage.setItem(SEEN_REVISIONS_KEY, JSON.stringify(next));
  } catch {
    // The marker clears for this session even when the browser blocks storage.
  }
  set(new Set(next));
}

/**
 * Calls `then` once a thread's comments satisfy `find`, such as when the server's event for a
 * comment just sent arrives. Gives up after two minutes.
 */
export function whenThreadComments<T>(
  threadRef: ScopedThreadRef,
  find: (views: ReadonlyArray<CommentView>) => T | undefined,
  then: (found: T) => void,
) {
  const atom = environmentThreadDetails.threadAtom(threadRef);
  let done = false;
  let unsubscribe = () => {};
  const timer = setTimeout(() => {
    done = true;
    unsubscribe();
  }, 120_000);
  const check = (thread: EnvironmentThread | null) => {
    if (done) return;
    const found = find(
      threadCommentViews(
        thread === null
          ? undefined
          : mergeThreadComments(thread.projection.comments, thread.projection.diffComments),
      ),
    );
    if (found === undefined) return;
    done = true;
    clearTimeout(timer);
    unsubscribe();
    then(found);
  };
  unsubscribe = appAtomRegistry.subscribe(atom, check, { immediate: true });
  if (done) unsubscribe();
}
