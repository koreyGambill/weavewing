import { useAtomSet } from "@effect/atom-react";
import {
  commentNumber,
  type EnvironmentId,
  type PullRequestRef,
  type PullRequestReviewGuide,
  type ScopedThreadRef,
} from "@weave/contracts";
import {
  diffCommentViews,
  isPullRequestComment,
  type DiffCommentView,
} from "@weave/client-runtime/comments";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { PencilLineIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { createPullRequestDiffFileContentsLoader } from "~/lib/diffFileContents";
import { isEditableFocused } from "~/lib/editableFocus";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";
import { openCommentAtom, useThreadCommentViews } from "~/state/comments";
import { useDiffCommentAction, useDiffCommentSurface } from "../../diffs/DiffCommentLayer";
import { Button } from "../../ui/button";

import { isCommandPaletteOpen } from "~/commandPaletteBus";

import { GuideRail } from "./GuideRail";
import { GuideStop } from "./GuideStop";
import type { ExcerptCommenting, GuideDiffComments } from "./GuideExcerpt";
import {
  guideProgressKey,
  guideRunKey,
  useGuideProgress,
  useGuideRunStore,
  type GuideProgress,
} from "./guideRunStore";
import { stepTourPosition, stopFilePaths } from "@weave/client-runtime/review-guide-tour";
import { useGuideDiffFiles } from "./useGuideDiffFiles";

export function GuideTour({
  environmentId,
  reference,
  guide,
  banner,
  active,
  commenting,
  commentThreadRef,
  onAsk,
  onFinish,
  onOpenFile,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  guide: PullRequestReviewGuide;
  banner: ReactNode;
  active: boolean;
  commenting: ExcerptCommenting | null;
  /** The thread whose tile shows this pull request; it owns comments made here. */
  commentThreadRef: ScopedThreadRef | null;
  onAsk: ((stop: number, question: string) => void) | null;
  onFinish: (() => void) | null;
  onOpenFile: (path: string) => void;
}) {
  const key = guideProgressKey(guideRunKey(environmentId, reference), guide.headSha);
  const tour = useGuideProgress(key);
  const update = (change: (current: GuideProgress) => Partial<GuideProgress>) =>
    useGuideRunStore.getState().setProgress(key, (current) => ({ ...current, ...change(current) }));
  const [railOpen, setRailOpen] = useState(false);

  const stopCount = guide.stops.length;
  const position = Math.max(Math.min(tour.position, stopCount - 1), 0);
  const stop = guide.stops[position] ?? null;

  const wantedPaths = stop === null ? [] : stopFilePaths(stop);
  const diff = useGuideDiffFiles({
    environmentId,
    reference,
    headSha: guide.headSha,
    wantedPaths,
  });
  const surface = useDiffCommentSurface({
    threadRef: commentThreadRef,
    surface: "pull-request-guide",
    matches: (anchor) => isPullRequestComment(anchor, reference),
    files: [...diff.files.values()],
    // Excerpts show slices; the Code tab lists outdated comments.
    complete: false,
  });
  const commentAction = useDiffCommentAction({
    threadRef: commentThreadRef,
    surface: "pull-request-guide",
    unavailableReason: "Open this pull request in a thread to comment",
  });
  const diffComments: GuideDiffComments | null = surface.enabled
    ? {
        surface,
        action: commentAction.action,
        warm: commentAction.warm,
        target: {
          type: "pullRequest",
          projectId: reference.projectId,
          ...(reference.host === undefined ? {} : { host: reference.host }),
          repository: reference.repository,
          number: reference.number,
          headSha: guide.headSha,
        },
      }
    : null;
  const prComments = diffCommentViews(useThreadCommentViews(commentThreadRef)).filter((view) =>
    isPullRequestComment(view.anchor, reference),
  );
  const stopPaths = new Set(wantedPaths);
  const setOpen = useAtomSet(openCommentAtom);
  // A comment outside the excerpts opens on its line in the Code tab.
  const openInCode = (view: DiffCommentView) => {
    if (commentThreadRef === null) return;
    onOpenFile(view.anchor.path);
    setOpen({
      threadKey: scopedThreadKey(commentThreadRef),
      commentId: view.comment.id,
      surface: "pull-request-code",
    });
  };
  const revision = guide.revisions?.at(-1) ?? null;
  const getDiffFileContents = useAtomCommand(pullRequestEnvironment.diffFileContents);
  const loadDiffFiles = createPullRequestDiffFileContentsLoader(getDiffFileContents, {
    environmentId,
    reference,
    commit: null,
    cacheKey: `pull-request-guide:${key}`,
  });

  const scrollRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLElement>(null);
  const goTo = (next: number) => {
    const focused = document.activeElement;
    if (scrollRef.current?.contains(focused) && !railRef.current?.contains(focused)) {
      scrollRef.current.focus({ preventScroll: true });
    }
    update((current) => ({
      position: next,
      seen: next > position ? new Set(current.seen).add(position) : current.seen,
    }));
    setRailOpen(false);
    scrollRef.current?.scrollTo({ top: 0 });
  };
  const step = (delta: 1 | -1) => goTo(stepTourPosition(position, delta, stopCount));

  const stepFromKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || isCommandPaletteOpen()) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key !== "j" && key !== "k") return;
    if (isEditableFocused(event.target)) return;
    event.preventDefault();
    step(key === "j" ? 1 : -1);
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- document keydown listener for j/k tour stepping while the guide is active
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => stepFromKey(event);
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [active]);

  return (
    <div
      ref={scrollRef}
      tabIndex={-1}
      aria-keyshortcuts="J K"
      className="@container/guide relative h-full overflow-y-auto scrollbar-gutter-both outline-none"
    >
      <div className="mx-auto grid max-w-[100rem] gap-6 px-4 py-4 @min-[56rem]/guide:grid-cols-[16rem_minmax(0,1fr)] @min-[90rem]/guide:gap-8 @min-[90rem]/guide:px-6">
        <aside ref={railRef} className="sticky top-4 self-start @max-[56rem]/guide:hidden">
          <GuideRail stops={guide.stops} position={position} seen={tour.seen} onSelect={goTo} />
        </aside>
        <main className="flex min-w-0 flex-col gap-4">
          {banner}
          {revision !== null ? (
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <PencilLineIcon aria-hidden className="size-3.5" />
              Revised from{" "}
              {revision.comments.length === 1
                ? "1 comment"
                : `${revision.comments.length} comments`}
              {revision.comments.map((id) => {
                const view = prComments.find((candidate) => candidate.comment.id === id);
                return view === undefined ? (
                  <span key={id} className="tabular-nums">
                    #{commentNumber(id)}
                  </span>
                ) : (
                  <Button
                    key={id}
                    size="micro"
                    variant="link"
                    onClick={() => openInCode(view)}
                  >
                    #{commentNumber(id)}
                  </Button>
                );
              })}
            </p>
          ) : null}
          {diff.error !== null ? (
            <p className="text-xs text-muted-foreground">
              The diff could not be loaded, so excerpts are missing: {diff.error}
            </p>
          ) : null}
          {stop === null ? (
            <p className="text-sm text-muted-foreground">This change has no files to tour.</p>
          ) : (
            <GuideStop
              key={position}
              stop={stop}
              index={position}
              stopCount={stopCount}
              railOpen={railOpen}
              onRailOpenChange={setRailOpen}
              stopList={
                <GuideRail
                  stops={guide.stops}
                  position={position}
                  seen={tour.seen}
                  onSelect={goTo}
                />
              }
              nextTitle={guide.stops[position + 1]?.title ?? null}
              files={diff.files}
              loadDiffFiles={loadDiffFiles}
              diffLoading={diff.loading}
              commenting={commenting}
              diffComments={diffComments}
              comments={prComments.filter((view) => stopPaths.has(view.anchor.path))}
              onOpenComment={openInCode}
              onStep={step}
              onAsk={onAsk === null ? null : (question) => onAsk(position, question)}
              onFinish={
                onFinish === null
                  ? null
                  : () => {
                      update((current) => ({ seen: new Set(current.seen).add(position) }));
                      onFinish();
                    }
              }
              onOpenFile={onOpenFile}
            />
          )}
        </main>
      </div>
      {surface.layer}
    </div>
  );
}
