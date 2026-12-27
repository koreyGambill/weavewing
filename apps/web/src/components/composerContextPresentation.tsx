import ChatMarkdown from "./ChatMarkdown";
import { isSvgAttachment } from "@weave/shared/image";
import { ReadOnlySourcePreview } from "./files/AttachmentFilePreview";
import {
  COMPOSER_CONTEXT_REVIEW_TEXT_MAX_CHARS,
  type ComposerContextRecord,
  type EnvironmentContextRecord,
  type ArtifactAnswerContextRecord,
  type WaitingItemContextRecord,
  type PageAnswerContextRecord,
  type GoalContextRecord,
  type PreviewAnnotationPayload,
  type ThreadContextRecord,
} from "@weave/contracts";
import { formatAttachmentSize } from "@weave/client-runtime/state/attachments";
import { videoMimeType } from "@weave/shared/video";
import { MessageCircleIcon, MousePointerClickIcon } from "lucide-react";
import { createContext, type ReactElement, type ReactNode, use } from "react";
import { ComposerContextActionsContext } from "./composerContextActions";

import type { ComposerFileAttachment, ComposerImageAttachment } from "~/composerDraftStore";
import { composerFileNeedsReattach, useComposerDraftStore } from "~/composerDraftStore";
import { useTheme } from "~/hooks/useTheme";
import type { AttachmentUploadState } from "~/lib/attachmentUploadState";
import { useAttachmentUploadProgress } from "~/hooks/useAttachmentUploadProgress";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import {
  fileContextReference,
  imageContextReference,
  isPullRequestSummaryContext,
  pullRequestContextDisplayState,
  pullRequestContextKindLabel,
  previewAnnotationContextId,
  previewAnnotationContextLabel,
  reviewCommentContextId,
  reviewCommentContextLabel,
  terminalContextReference,
  uploadedAttachmentContextRecord,
} from "~/lib/composerContextRecords";
import type { TerminalContextDraft } from "~/lib/terminalContext";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import { ComposerPendingTerminalContextChip } from "./chat/ComposerPendingTerminalContexts";
import { EnvironmentContextChip } from "./EnvironmentContextChip";
import { GoalContextChip } from "./GoalContextChip";
import { PageAnswerChip } from "./chat/PageAnswerChip";
import { QuestionAnswerChip, QuestionDiscussChip } from "./questions/QuestionAnswerChip";
import { QuestionNoteField } from "./questions/QuestionNoteField";
import { Button } from "./ui/button";
import { ThreadContextChip } from "./ThreadContextChip";
import { useLinkedEnvironments } from "~/state/peerLinks";
import {
  createContextPresentationRegistry,
  type ContextPresentationCapability,
} from "./contextPresentationRegistry";
import type { ContextChipKind } from "./ContextChip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import {
  ContextChipPopover,
  ContextChipShell,
  FileChip,
  ImageChipButton,
  PULL_REQUEST_CHIP_KINDS,
  PullRequestChip,
  UnresolvedChip,
} from "./contextChipParts";

/** An image the message being edited was already sent with, which has no local file. */
export type SentImageRecord = Extract<
  ComposerContextRecord,
  { kind: "image"; attachmentId: string }
>;

export type ComposerDraftContextRecord =
  | { kind: "terminal"; record: TerminalContextDraft }
  | { kind: "review-comment"; record: ReviewCommentContext }
  | {
      kind: "preview-annotation";
      record: PreviewAnnotationPayload;
      screenshot?: ComposerImageAttachment | undefined;
    }
  | {
      kind: "image";
      record: ComposerImageAttachment;
      upload?: AttachmentUploadState | undefined;
      /** The browser could not keep it with the draft. */
      unsaved?: boolean | undefined;
    }
  | { kind: "sent-image"; record: SentImageRecord; url: string | null }
  | { kind: "file"; record: ComposerFileAttachment; upload?: AttachmentUploadState | undefined }
  | { kind: "thread"; record: ThreadContextRecord }
  | { kind: "environment"; record: EnvironmentContextRecord }
  | { kind: "waiting-item"; record: WaitingItemContextRecord }
  | { kind: "page-answer"; record: PageAnswerContextRecord }
  | { kind: "goal"; record: GoalContextRecord }
  | { kind: "artifact-answer"; record: ArtifactAnswerContextRecord };

export {
  ComposerContextActionsContext,
  type ComposerContextActions,
} from "./composerContextActions";

export type ComposerDraftContextRecords = ReadonlyMap<string, ComposerDraftContextRecord>;

export const EMPTY_COMPOSER_CONTEXT_RECORDS: ComposerDraftContextRecords = new Map();

export function uploadedContextRecordFromDraft(entry: ComposerDraftContextRecord) {
  if (entry.kind === "sent-image") return entry.record;
  if (entry.kind !== "image" && entry.kind !== "file") return null;
  return uploadedAttachmentContextRecord(entry.record, entry.upload);
}

export const ComposerContextRecordsContext = createContext<ComposerDraftContextRecords>(
  EMPTY_COMPOSER_CONTEXT_RECORDS,
);

export function composerContextRecordsFromDraft(input: {
  terminalContexts: ReadonlyArray<TerminalContextDraft>;
  reviewComments?: ReadonlyArray<ReviewCommentContext>;
  previewAnnotations?: ReadonlyArray<PreviewAnnotationPayload>;
  threadContexts?: ReadonlyArray<ThreadContextRecord>;
  environmentContexts?: ReadonlyArray<EnvironmentContextRecord>;
  waitingItems?: ReadonlyArray<WaitingItemContextRecord>;
  pageAnswers?: ReadonlyArray<PageAnswerContextRecord>;
  goals?: ReadonlyArray<GoalContextRecord>;
  artifactAnswers?: ReadonlyArray<ArtifactAnswerContextRecord>;
  images?: ReadonlyArray<ComposerImageAttachment>;
  unsavedImageIds?: ReadonlyArray<string> | undefined;
  sentImages?: ReadonlyArray<{
    readonly mark: SentImageRecord | null;
    readonly url: string | null;
  }>;
  files?: ReadonlyArray<ComposerFileAttachment>;
  uploadsByImageId?: Readonly<Record<string, AttachmentUploadState>>;
}): ComposerDraftContextRecords {
  const records = new Map<string, ComposerDraftContextRecord>();
  for (const { mark, url } of input.sentImages ?? []) {
    if (mark) records.set(mark.contextId, { kind: "sent-image", record: mark, url });
  }
  for (const record of input.images ?? []) {
    records.set(imageContextReference(record).contextId, {
      kind: "image",
      record,
      upload: input.uploadsByImageId?.[record.id],
      unsaved: input.unsavedImageIds?.includes(record.id),
    });
  }
  for (const record of input.files ?? []) {
    records.set(fileContextReference(record).contextId, {
      kind: "file",
      record,
      upload: input.uploadsByImageId?.[record.id],
    });
  }
  for (const record of input.terminalContexts) {
    records.set(terminalContextReference(record).contextId, { kind: "terminal", record });
  }
  for (const record of input.reviewComments ?? []) {
    records.set(reviewCommentContextId(record.id), { kind: "review-comment", record });
  }
  const imagesById = new Map((input.images ?? []).map((image) => [image.id, image]));
  for (const record of input.previewAnnotations ?? []) {
    records.set(previewAnnotationContextId(record.id), {
      kind: "preview-annotation",
      record,
      screenshot: imagesById.get(record.id),
    });
  }
  for (const record of input.threadContexts ?? []) {
    records.set(record.contextId, { kind: "thread", record });
  }
  for (const record of input.environmentContexts ?? []) {
    records.set(record.contextId, { kind: "environment", record });
  }
  for (const record of input.waitingItems ?? []) {
    records.set(record.contextId, { kind: "waiting-item", record });
  }
  for (const record of input.pageAnswers ?? []) {
    records.set(record.contextId, { kind: "page-answer", record });
  }
  for (const record of input.goals ?? []) {
    records.set(record.contextId, { kind: "goal", record });
  }
  for (const record of input.artifactAnswers ?? []) {
    records.set(record.contextId, { kind: "artifact-answer", record });
  }
  return records;
}

function ContextChip(props: {
  icon: ReactElement;
  label: string;
  kindLabel: string;
  details: ReactNode;
  detailsMode: ContextPresentationCapability["details"];
  kind: ContextChipKind;
  copyMarkdown?: string | undefined;
}) {
  if (props.detailsMode === "popover") {
    return (
      <ContextChipPopover
        kind={props.kind}
        icon={props.icon}
        label={props.label}
        accessibleLabel={props.kindLabel + ", " + props.label}
        copyMarkdown={props.copyMarkdown}
      >
        {props.details}
      </ContextChipPopover>
    );
  }
  return (
    <ContextChipShell
      kind={props.kind}
      icon={props.icon}
      label={props.label}
      aria-label={
        props.detailsMode === "tooltip" ? `${props.kindLabel}, ${props.label}` : undefined
      }
      data-markdown-copy={props.copyMarkdown}
      tooltip={props.detailsMode === "tooltip" ? props.details : undefined}
    />
  );
}

function useUploadStatusSuffix(
  key: string,
  upload: AttachmentUploadState | undefined,
): string | null {
  const progress = useAttachmentUploadProgress(key, upload);
  if (upload?.status === "failed") return "upload failed";
  return progress;
}

function attachmentTooltip(
  attachment: Pick<ComposerFileAttachment, "name" | "sizeBytes">,
  upload: AttachmentUploadState | undefined,
): string {
  const lines = [attachment.name, formatAttachmentSize(attachment.sizeBytes)];
  if (upload?.status === "failed") lines.push("", upload.reason);
  return lines.join("\n");
}

function ImageContextChip(props: {
  record: Pick<ComposerImageAttachment, "id" | "name" | "sizeBytes"> & {
    readonly previewUrl: string | undefined;
  };
  upload?: AttachmentUploadState | undefined;
  unsaved?: boolean | undefined;
}) {
  const actions = use(ComposerContextActionsContext);
  const uploadSuffix = useUploadStatusSuffix(props.record.id, props.upload);
  const suffix = uploadSuffix ?? (props.unsaved ? "not saved" : null);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ImageChipButton
            name={props.record.name}
            previewUrl={props.record.previewUrl}
            size={formatAttachmentSize(props.record.sizeBytes)}
            suffix={suffix}
            onClick={() => actions.expandImage(props.record.id)}
          />
        }
      />
      <TooltipPopup side="top" className="whitespace-pre-wrap">
        {props.record.previewUrl ? (
          <img
            src={props.record.previewUrl}
            alt=""
            className="mb-1.5 max-h-64 max-w-full rounded-sm object-contain"
          />
        ) : null}
        {attachmentTooltip(props.record, props.upload)}
        {props.unsaved
          ? "\n\nDraft attachment could not be saved locally and may be lost on navigation."
          : null}
      </TooltipPopup>
    </Tooltip>
  );
}

function FileContextChip(props: {
  record: ComposerFileAttachment;
  upload: AttachmentUploadState | undefined;
}) {
  const actions = use(ComposerContextActionsContext);
  const { resolvedTheme } = useTheme();
  const needsReattach = composerFileNeedsReattach(props.record);
  const uploadSuffix = useUploadStatusSuffix(props.record.id, props.upload);
  const suffix = needsReattach ? "attach again" : uploadSuffix;
  const size = formatAttachmentSize(props.record.sizeBytes);
  const isVideo = videoMimeType(props.record) !== null;
  return (
    <FileChip
      name={props.record.name}
      svgPreview={
        isSvgAttachment(props.record)
          ? {
              file: props.record.file,
              environmentId: props.record.uploadEnvironmentId,
              attachmentId: props.record.uploadedAttachmentId,
            }
          : undefined
      }
      size={size}
      isVideo={isVideo}
      theme={resolvedTheme}
      error={props.upload?.status === "failed"}
      unresolved={needsReattach}
      suffix={suffix}
      accessibleLabel={`${isVideo && !needsReattach ? "Preview video" : "File"} attachment, ${props.record.name}, ${size}`}
      onOpen={
        !needsReattach
          ? () =>
              isVideo ? actions.expandVideo(props.record.id) : actions.openFile(props.record.id)
          : undefined
      }
      tooltip={
        needsReattach
          ? `${props.record.name} was not saved with this draft. Attach it again to send it.`
          : attachmentTooltip(props.record, props.upload)
      }
    />
  );
}

function PullRequestContextChip(props: { record: ReviewCommentContext; kind: ContextChipKind }) {
  const actions = use(ComposerContextActionsContext);
  const metadata = props.record.pullRequest;
  if (metadata === undefined) return null;
  return (
    <PullRequestChip
      metadata={metadata}
      environmentId={actions.environmentId}
      label={reviewCommentContextLabel(props.record)}
      kindLabel={pullRequestContextKindLabel(props.record)}
      kind={props.kind}
      onOpen={actions.openPullRequest}
    />
  );
}

function previewAnnotationTooltip(annotation: PreviewAnnotationPayload): string {
  const lines = [annotation.pageTitle?.trim() || annotation.pageUrl];
  if (annotation.comment.trim()) lines.push("", annotation.comment.trim());
  const targets: string[] = [];
  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  if (annotation.elements.length > 0) targets.push(plural(annotation.elements.length, "element"));
  if (annotation.regions.length > 0) targets.push(plural(annotation.regions.length, "region"));
  if (annotation.strokes.length > 0) targets.push(plural(annotation.strokes.length, "drawing"));
  if (annotation.styleChanges.length > 0) {
    targets.push(plural(annotation.styleChanges.length, "style change"));
  }
  if (targets.length > 0) lines.push("", targets.join(", "));
  return lines.join("\n");
}

function ComposerReviewCommentDetails(props: {
  comment: ReviewCommentContext;
  /** Present for a comment staged in this composer, which then edits and removes it in place. */
  editing?: { onTextChange: (text: string) => void; onRemove: () => void } | undefined;
}) {
  const { comment, editing } = props;
  const location = comment.filePath.startsWith("artifact:")
    ? comment.sectionTitle
    : comment.filePath;
  return (
    <div className="space-y-2 overflow-hidden rounded-lg border border-border/70 bg-background/70 p-3">
      <div className="space-y-1">
        <div className="truncate text-xs font-medium text-foreground">{location}</div>
        <div className="text-secondary-label text-2xs">
          {comment.sectionTitle} · {comment.rangeLabel}
        </div>
      </div>
      {editing ? (
        <QuestionNoteField
          size="sm"
          rows={3}
          aria-label={`Comment on ${reviewCommentContextLabel(comment)}`}
          maxLength={COMPOSER_CONTEXT_REVIEW_TEXT_MAX_CHARS}
          placeholder="Your comment…"
          value={comment.text}
          onChange={(event) => editing.onTextChange(event.target.value)}
        />
      ) : comment.text.trim() ? (
        <ChatMarkdown text={comment.text.trim()} cwd={undefined} />
      ) : null}
      {comment.diff.trim() ? (
        <div className="flex max-h-64 min-h-0 flex-col overflow-hidden rounded-md border border-border">
          <ReadOnlySourcePreview name="review.diff" text={comment.diff} />
        </div>
      ) : null}
      {editing ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            Edits here change the comment in the diff too.
          </p>
          <Button size="xs" variant="outline" onClick={editing.onRemove}>
            Remove from message
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * A review comment staged in a composer opens to edit its text in place, the same stored comment
 * the diff or file view shows; anywhere else, and with `sent`, it only shows the comment. A pull
 * request summary without its pull request's details only shows the summary.
 */
export function ReviewCommentChip(props: {
  record: ReviewCommentContext;
  detailsMode: ContextPresentationCapability["details"];
  sent?: { copyMarkdown: string } | undefined;
}) {
  const { record } = props;
  const { composerTarget } = use(ComposerContextActionsContext);
  const label = reviewCommentContextLabel(record);
  if (isPullRequestSummaryContext(record)) {
    const pullRequestState = pullRequestContextDisplayState(record) ?? "unknown";
    return (
      <ContextChip
        icon={<PullRequestGlyph.pullRequest />}
        label={label}
        kindLabel={pullRequestContextKindLabel(record)}
        details={<ComposerReviewCommentDetails comment={record} />}
        detailsMode={props.detailsMode}
        kind={PULL_REQUEST_CHIP_KINDS[pullRequestState]}
        copyMarkdown={props.sent?.copyMarkdown}
      />
    );
  }
  if (composerTarget === undefined || props.sent !== undefined)
    return (
      <ContextChip
        icon={<MessageCircleIcon />}
        label={label}
        kindLabel="Review comment"
        details={<ComposerReviewCommentDetails comment={record} />}
        detailsMode={props.detailsMode}
        kind="review-comment"
        copyMarkdown={props.sent?.copyMarkdown}
      />
    );
  const changeText = (text: string) => {
    const store = useComposerDraftStore.getState();
    const comments = store.getComposerDraft(composerTarget)?.reviewComments ?? [];
    store.setReviewComments(
      composerTarget,
      comments.map((comment) => (comment.id === record.id ? { ...comment, text } : comment)),
    );
  };
  // A comment left empty would send as nothing, so closing on one removes it as Remove does.
  const removeIfEmpty = (open: boolean) => {
    if (open) return;
    const store = useComposerDraftStore.getState();
    const stored = store
      .getComposerDraft(composerTarget)
      ?.reviewComments.find((comment) => comment.id === record.id);
    if (stored !== undefined && stored.text.trim() === "")
      store.removeReviewComment(composerTarget, record.id);
  };
  return (
    <ContextChipPopover
      kind="review-comment"
      icon={<MessageCircleIcon />}
      label={label}
      accessibleLabel={`Review comment, ${label}`}
      composerLayer
      onOpenChange={removeIfEmpty}
    >
      <ComposerReviewCommentDetails
        comment={record}
        editing={{
          onTextChange: changeText,
          onRemove: () =>
            useComposerDraftStore.getState().removeReviewComment(composerTarget, record.id),
        }}
      />
    </ContextChipPopover>
  );
}

function ComposerPreviewAnnotationDetails({
  annotation,
  screenshot,
}: {
  annotation: PreviewAnnotationPayload;
  screenshot: ComposerImageAttachment | undefined;
}) {
  const summary = previewAnnotationTooltip(annotation);
  const screenshotUrl = annotation.screenshot?.dataUrl || screenshot?.previewUrl;
  return (
    <div className="overflow-hidden rounded-lg border border-border/70 bg-background/70">
      {screenshotUrl ? (
        <img
          src={screenshotUrl}
          alt="Annotated preview crop"
          className="max-h-64 w-full border-border/70 border-b bg-muted object-contain"
        />
      ) : (
        <div className="border-border/70 border-b bg-muted/40 px-3 py-2 text-secondary-label text-xs">
          Screenshot unavailable
        </div>
      )}
      <div className="whitespace-pre-wrap wrap-break-word px-3 py-2.5 text-sm text-foreground">
        {summary}
      </div>
    </div>
  );
}

function ComposerThreadContextChip(props: { record: ThreadContextRecord }) {
  const { environmentId } = use(ComposerContextActionsContext);
  const linkedEnvironments = useLinkedEnvironments(environmentId);
  return (
    <ThreadContextChip
      record={props.record}
      unreadable={
        environmentId !== null &&
        props.record.environmentId !== environmentId &&
        !linkedEnvironments.has(props.record.environmentId)
      }
    />
  );
}

function ComposerPageAnswerChip(props: { record: PageAnswerContextRecord }) {
  const { editPageAnswer, threadRef } = use(ComposerContextActionsContext);
  return (
    <PageAnswerChip
      record={props.record}
      threadRef={threadRef}
      onTextChange={
        editPageAnswer ? (text) => editPageAnswer(props.record.contextId, text) : undefined
      }
    />
  );
}

function UnresolvedContextChip(props: { label: string }) {
  return (
    <UnresolvedChip
      label={props.label}
      tooltip="This context is no longer available. Remove it or attach it again."
    />
  );
}

interface ComposerContextRenderContext {
  label: string;
}

const composerContextPresentationRegistry = createContextPresentationRegistry<
  ComposerDraftContextRecord,
  ComposerContextRenderContext,
  ReactElement
>({
  requiredKinds: [
    "image",
    "file",
    "terminal",
    "review-comment",
    "preview-annotation",
    "thread",
    "environment",
    "artifact-answer",
    "waiting-item",
    "page-answer",
    "goal",
  ],
  handlers: [
    {
      kind: "waiting-item",
      canRender: (entry) => entry.kind === "waiting-item",
      render: (entry, context) =>
        entry.kind === "waiting-item" ? (
          <QuestionDiscussChip record={entry.record} />
        ) : (
          <UnresolvedContextChip label={context.label} />
        ),
    },
    {
      kind: "page-answer",
      canRender: (entry) => entry.kind === "page-answer",
      render: (entry, context) =>
        entry.kind === "page-answer" ? (
          <ComposerPageAnswerChip record={entry.record} />
        ) : (
          <UnresolvedContextChip label={context.label} />
        ),
    },
    {
      kind: "artifact-answer",
      canRender: (entry) => entry.kind === "artifact-answer",
      render: (entry) =>
        entry.kind === "artifact-answer" ? <QuestionAnswerChip record={entry.record} /> : <></>,
    },

    {
      kind: "terminal",
      canRender: (entry) => entry.kind === "terminal",
      render: (entry, context, definition) =>
        entry.kind === "terminal" ? (
          <ComposerPendingTerminalContextChip
            context={entry.record}
            detailsMode={definition.capabilities.details}
          />
        ) : (
          <UnresolvedContextChip label={context.label} />
        ),
    },
    {
      kind: "image",
      canRender: (entry) => entry.kind === "image" || entry.kind === "sent-image",
      render: (entry, context) =>
        entry.kind === "image" ? (
          <ImageContextChip record={entry.record} upload={entry.upload} unsaved={entry.unsaved} />
        ) : entry.kind === "sent-image" ? (
          <ImageContextChip
            record={{
              id: entry.record.attachmentId,
              name: entry.record.name,
              sizeBytes: entry.record.sizeBytes,
              previewUrl: entry.url ?? undefined,
            }}
          />
        ) : (
          <UnresolvedContextChip label={context.label} />
        ),
    },
    {
      kind: "file",
      canRender: (entry) => entry.kind === "file",
      render: (entry, context) =>
        entry.kind === "file" ? (
          <FileContextChip record={entry.record} upload={entry.upload} />
        ) : (
          <UnresolvedContextChip label={context.label} />
        ),
    },
    {
      kind: "review-comment",
      canRender: (entry) => entry.kind === "review-comment",
      render: (entry, context, definition) => {
        if (entry.kind !== "review-comment") {
          return <UnresolvedContextChip label={context.label} />;
        }
        const isPullRequest = isPullRequestSummaryContext(entry.record);
        const pullRequestState = pullRequestContextDisplayState(entry.record) ?? "unknown";
        if (isPullRequest && entry.record.pullRequest !== undefined) {
          return (
            <PullRequestContextChip
              record={entry.record}
              kind={PULL_REQUEST_CHIP_KINDS[pullRequestState]}
            />
          );
        }
        return (
          <ReviewCommentChip record={entry.record} detailsMode={definition.capabilities.details} />
        );
      },
    },
    {
      kind: "preview-annotation",
      canRender: (entry) => entry.kind === "preview-annotation",
      render: (entry, context, definition) =>
        entry.kind === "preview-annotation" ? (
          <ContextChip
            icon={<MousePointerClickIcon />}
            label={previewAnnotationContextLabel(entry.record)}
            kindLabel="Preview annotation"
            details={
              <ComposerPreviewAnnotationDetails
                annotation={entry.record}
                screenshot={entry.screenshot}
              />
            }
            detailsMode={definition.capabilities.details}
            kind="preview-annotation"
          />
        ) : (
          <UnresolvedContextChip label={context.label} />
        ),
    },
    {
      kind: "thread",
      canRender: (entry) => entry.kind === "thread",
      render: (entry, context) =>
        entry.kind === "thread" ? (
          <ComposerThreadContextChip record={entry.record} />
        ) : (
          <UnresolvedContextChip label={context.label} />
        ),
    },
    {
      kind: "goal",
      canRender: (entry) => entry.kind === "goal",
      render: (entry, context) =>
        entry.kind === "goal" ? (
          <GoalContextChip record={entry.record} />
        ) : (
          <UnresolvedContextChip label={context.label} />
        ),
    },
    {
      kind: "environment",
      canRender: (entry) => entry.kind === "environment",
      render: (entry, context) =>
        entry.kind === "environment" ? (
          <EnvironmentContextChip record={entry.record} />
        ) : (
          <UnresolvedContextChip label={context.label} />
        ),
    },
  ],
  fallback: (_kind, _entry, context) => <UnresolvedContextChip label={context.label} />,
});

export function ComposerContextReferenceChip(props: {
  kind: string;
  contextId: string;
  label: string;
}): ReactElement {
  const records = use(ComposerContextRecordsContext);
  return composerContextPresentationRegistry.render(props.kind, records.get(props.contextId), {
    label: props.label,
  });
}
