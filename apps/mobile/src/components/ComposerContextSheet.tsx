import { Button } from "./ui/Button";
import * as Dialog from "./ui/Dialog";
import { useOpenPullRequest } from "../native/useOpenPullRequest";
import { filePreviewKind } from "@weave/shared/filePreview";
import {
  sentContextSections,
  sentReferenceQuestionId,
  type SentContextBlock,
} from "@weave/shared/sentContext";
import { type ComponentProps, type ReactNode, useState } from "react";
import {
  citedHtmlPage,
  citedThreadQuestion,
  citedTrackedAnswer,
  type ArtifactAnswerContextRecord,
  type AssistantCitation,
  type ComposerContextRecord,
  type ElementContextSource,
  type EnvironmentId,
  type ProjectId,
  type ResponseContextRecord,
  type ScopedThreadRef,
  type WaitingItemContextRecord,
} from "@weave/contracts";
import { formatAttachmentSize } from "@weave/client-runtime/state/attachments";
import { sourceControlClients } from "@weave/client-runtime/source-control-clients";
import { videoMimeType } from "@weave/shared/video";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { REVIEW_MONO_FONT_FAMILY } from "../features/review/reviewDiffRendering";
import { ReviewCommentCard, useReviewCommentColors } from "../features/review/ReviewCommentCard";
import {
  composerAttachmentInlineUri,
  isFileBackedComposerAttachment,
  type DraftComposerAttachment,
} from "../lib/composerImages";
import { contextImageGallery } from "../lib/contextImageGallery";
import { FilePreviewModal } from "./ui/FilePreviewModal";
import { VideoPreviewModal } from "./ui/VideoPreviewModal";
import { ComposerContextAttachment } from "./ComposerContextAttachment";
import { AppText as Text } from "./ui/AppText";
import { ContextField } from "./ContextField";
import { SentQuestionDetails } from "../features/threads/questions/SentQuestionDetails";
import type { QuestionThreadRef } from "../state/thread-questions";
import { Sheet } from "./ui/Sheet";
import { SymbolView } from "./ui/AppSymbol";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import { getMobileTerminalTheme } from "../features/terminal/terminalTheme";

function ContextSource(props: { source: ElementContextSource | null }) {
  const source = props.source;
  if (!source) return null;
  const location = source.fileName
    ? `${source.fileName}${source.lineNumber !== null ? `:${source.lineNumber}${source.columnNumber !== null ? `:${source.columnNumber}` : ""}` : ""}`
    : null;
  return (
    <ContextField
      label="Source"
      value={[source.functionName, location].filter(Boolean).join("\n")}
      code
    />
  );
}

/**
 * Keeps the source it opened with. The viewer takes a new source object for the same file as another
 * tap, so one made on every render would open the file again while it closes.
 */
function OpenedFilePreview(props: ComponentProps<typeof FilePreviewModal>) {
  const [source] = useState(props.source);
  return <FilePreviewModal {...props} source={source} />;
}

export function ComposerContextSheet(props: {
  readonly label: string;
  readonly record: ComposerContextRecord | undefined;
  /** The quote a chip stands for, which has no record: its link carries the text. */
  readonly quote?: AssistantCitation | undefined;
  readonly onClose: () => void;
  readonly onRemove?: () => void;
  readonly onOpenAttachment?: () => void;
  readonly onOpenPullRequest?: () => void;
  readonly skillDescription?: string;
  readonly onOpenSkill?: () => void;
  readonly onOpenThread?: (thread: ScopedThreadRef) => void;
  readonly environmentId?: EnvironmentId;
  readonly projectId?: ProjectId;
  readonly records?: ReadonlyArray<ComposerContextRecord>;
  readonly attachments?: ReadonlyArray<DraftComposerAttachment>;
  /** The sent message holding the reference, so a question reference shows its question. */
  readonly sentMessage?: { readonly threadRef: QuestionThreadRef; readonly messageId?: string };
  /** Lists what a sent message's references carried instead of one record's details. */
  readonly overview?: {
    readonly entries: readonly SentContextBlock[];
    readonly onOpen: (entry: SentContextBlock) => void;
  };
  /** Returns to the overview a record was opened from. */
  readonly onBack?: () => void;
}) {
  const openPullRequest = useOpenPullRequest({
    context:
      props.environmentId && props.projectId
        ? { environmentId: props.environmentId, projectId: props.projectId }
        : undefined,
  });
  const reviewColors = useReviewCommentColors();
  const insets = useSafeAreaInsets();
  const { environmentThemes, themeId, themeAppearance } = useAppearancePreferences();
  const terminalTheme = getMobileTerminalTheme(themeId, themeAppearance, environmentThemes);
  const contentContainerStyle = {
    paddingHorizontal: 20,
    paddingTop: 12,
    gap: 16,
    paddingBottom: Math.max(20, insets.bottom),
  };
  if (props.overview) {
    const { entries, onOpen } = props.overview;
    return (
      <Sheet title={props.label} onClose={props.onClose}>
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ ...contentContainerStyle, gap: 8 }}
        >
          {entries.map((entry) => (
            <Pressable
              key={entry.contextId}
              accessibilityRole="button"
              accessibilityLabel={entry.label}
              accessibilityHint="Shows what this reference sent."
              onPress={() => onOpen(entry)}
              className="min-h-11 flex-row items-center gap-3 rounded-xl bg-subtle px-4 py-3 active:opacity-70"
            >
              <View className="min-w-0 flex-1 gap-0.5">
                <Text numberOfLines={1} className="font-weave-medium text-base text-foreground">
                  {entry.label}
                </Text>
                <Text numberOfLines={2} className="text-sm text-foreground-muted">
                  {entry.sections[0]?.text.trim()}
                </Text>
              </View>
              <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
            </Pressable>
          ))}
        </ScrollView>
      </Sheet>
    );
  }
  const record = props.record;
  const localAttachment =
    record && "attachmentId" in record
      ? props.attachments?.find((entry) => entry.id === record.attachmentId)
      : undefined;
  const localFile =
    localAttachment && isFileBackedComposerAttachment(localAttachment)
      ? localAttachment
      : undefined;
  if (record && !("payload" in record) && (record.kind === "image" || record.kind === "file")) {
    const mimeType = videoMimeType(record) ?? record.mimeType;
    const previewKind = filePreviewKind(record, { richDocuments: false });
    const resource = {
      _tag: "attachment" as const,
      attachmentId: record.attachmentId,
      fileName: record.name,
      mimeType,
    };
    const remoteSource = props.environmentId
      ? { environmentId: props.environmentId, resource }
      : null;
    if (videoMimeType(record)) {
      if (localFile?.type === "file") {
        return (
          <VideoPreviewModal
            source={{ type: "local", attachment: localFile }}
            onRequestClose={props.onClose}
          />
        );
      }
      if (remoteSource && !localFile) {
        return (
          <VideoPreviewModal
            source={{
              type: "media",
              name: record.name,
              mimeType,
              ...remoteSource,
              actionsSource: { name: record.name, mimeType, ...remoteSource },
            }}
            onRequestClose={props.onClose}
          />
        );
      }
    } else if (record.kind === "image" || previewKind === "image" || previewKind === "pdf") {
      const inlineUri = composerAttachmentInlineUri(localAttachment);
      const source = localFile
        ? { attachment: localFile }
        : inlineUri
          ? { uri: inlineUri }
          : remoteSource;
      if (source) {
        return (
          <OpenedFilePreview
            key={record.contextId}
            source={{
              kind: record.kind === "image" || previewKind === "image" ? "image" : "pdf",
              name: record.name,
              ...source,
              gallery: contextImageGallery(
                props.records ?? [],
                props.attachments ?? [],
                props.environmentId,
              ),
              actionsSource: { name: record.name, mimeType, ...source },
            }}
            onRequestClose={props.onClose}
          />
        );
      }
    }
  }
  const attachmentRecord =
    record && "attachmentId" in record
      ? record
      : record?.kind === "preview-annotation" && "screenshotContextId" in record
        ? props.records?.find(
            (entry) => entry.contextId === record.screenshotContextId && "attachmentId" in entry,
          )
        : undefined;
  const pullRequestUrl =
    record?.kind === "review-comment" && "pullRequest" in record
      ? record.pullRequest?.url
      : undefined;
  const changeRequestTerm = (
    (pullRequestUrl ? sourceControlClients.findByChangeRequestUrl(pullRequestUrl) : undefined) ??
    sourceControlClients.get(undefined)
  ).changeRequest.singular;
  const terminal = record?.kind === "terminal" && !("payload" in record) ? record : null;
  return (
    <Sheet
      title={terminal?.terminalLabel ?? props.label}
      onClose={props.onClose}
      {...(props.onBack ? { onBack: props.onBack } : {})}
    >
      <ScrollView
        nestedScrollEnabled
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={contentContainerStyle}
      >
        {props.onBack ? (
          <Button label="All sent context" tone="secondary" size="compact" onPress={props.onBack} />
        ) : null}
        {terminal ? (
          <Text className="text-sm text-foreground-muted">
            Lines {terminal.lineStart}–{terminal.lineEnd}
          </Text>
        ) : null}
        {props.quote ? (
          <>
            <ContextField label="From" value={quoteSource(props.quote)} />
            <ContextField label="Text" value={props.quote.text} />
            <ContextField label="Comment" value={props.quote.comment} />
          </>
        ) : !record ? (
          <Text className="text-foreground">
            Context unavailable. The reference was copied without its payload. Copy it again from
            the original message or remove it.
          </Text>
        ) : "payload" in record ? (
          <Text className="text-foreground">
            This context type is not supported by this version of the app. Its payload will be
            preserved when sent.
          </Text>
        ) : (
          <>
            {record.kind === "terminal" ? (
              <View
                className="overflow-hidden rounded-xl"
                style={{ backgroundColor: terminalTheme.background }}
              >
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator
                  contentContainerStyle={{ padding: 12 }}
                >
                  <Text
                    selectable
                    className="text-sm text-foreground"
                    style={{
                      fontFamily: REVIEW_MONO_FONT_FAMILY,
                      fontSize: 13,
                      lineHeight: 20,
                      color: terminalTheme.foreground,
                    }}
                  >
                    {record.text}
                  </Text>
                </ScrollView>
              </View>
            ) : null}
            {record.kind === "review-comment" ? (
              <>
                {record.pullRequest ? (
                  <ContextField
                    label={`#${record.pullRequest.number} · ${record.pullRequest.isDraft ? "draft" : record.pullRequest.state}`}
                    value={`${record.pullRequest.title}\n${record.pullRequest.headBranch} → ${record.pullRequest.baseBranch}`}
                  />
                ) : null}
                {!record.sectionId.startsWith("pull-request:") ? (
                  <>
                    <ReviewCommentCard
                      comment={{ ...record, id: record.contextId }}
                      colors={reviewColors}
                    />
                  </>
                ) : null}
              </>
            ) : null}
            {record.kind === "preview-annotation" ? (
              <>
                <ContextField label="Page" value={record.pageTitle ?? record.pageUrl} />
                <ContextField label="URL" value={record.pageUrl} />
                <ContextField label="Comment" value={record.comment} />
                <ContextField label="Selection" value={record.targetSummary} />
                <ContextField label="Requested changes" value={record.styleChanges.join("\n")} />
                {record.elements?.map(
                  (element, index) => (
                    /* oxlint-disable react/no-array-index-key -- Captured DOM elements are a fixed snapshot without persistent element IDs. */ <View
                      key={`${element.selector ?? element.tagName}:${index}`}
                      className="gap-3"
                    >
                      <ContextField
                        label="Element"
                        value={element.componentName ?? element.tagName}
                      />
                      <ContextField label="Selector" value={element.selector} code />
                      <ContextSource source={element.source} />
                      <ContextField label="HTML" value={element.htmlPreview} code />
                      <ContextField label="Styles" value={element.styles} code />
                    </View>
                  ) /* oxlint-enable react/no-array-index-key */,
                )}
              </>
            ) : null}
            {record.kind === "element" ? (
              <>
                <ContextField label="Page" value={record.pageUrl} />
                <ContextField label="Element" value={record.componentName ?? record.tagName} />
                <ContextField label="Selector" value={record.selector} code />
                <ContextSource source={record.source} />
                <ContextField label="HTML" value={record.htmlPreview} code />
                <ContextField label="Styles" value={record.styles} code />
              </>
            ) : null}
            {record.kind === "image" ? (
              <ContextField
                label="File"
                value={`${record.mimeType} · ${formatAttachmentSize(record.sizeBytes)}`}
              />
            ) : null}
            {record.kind === "mention" ? (
              <ContextField label="Path" value={record.path} code />
            ) : null}
            {record.kind === "artifact-answer" ? (
              <SentQuestionReference
                record={record}
                sentMessage={props.sentMessage}
                fallback={
                  <>
                    <ContextField label="Question" value={record.question} />
                    <ContextField label="Answer" value={record.choice} />
                    <ContextField label="Note" value={record.note} />
                  </>
                }
              />
            ) : null}
            {record.kind === "thread" ? (
              <View className="gap-3">
                <ContextField label="Thread" value={record.title} />
                {props.onOpenThread ? (
                  <Button
                    label="Open thread"
                    tone="secondary"
                    onPress={() =>
                      props.onOpenThread?.({
                        environmentId: record.environmentId,
                        threadId: record.threadId,
                      })
                    }
                    fullWidth
                  />
                ) : null}
              </View>
            ) : null}
            {record.kind === "environment" ? (
              <ContextField label="Machine" value={record.label} />
            ) : null}
            {record.kind === "goal" ? (
              <View className="gap-3">
                <ContextField label="Goal" value={record.title} />
                {record.initiative ? (
                  <ContextField label="Arc" value={record.initiative.name} />
                ) : null}
                {/* An agent wrote these, so they show as plain text. */}
                {record.finding ? (
                  <>
                    <ContextField label="Must stay true" value={record.finding.promise} />
                    <ContextField
                      label="What a watching agent found"
                      value={record.finding.sentence}
                    />
                    <ContextField label="Its evidence" value={record.finding.evidence.join("\n")} />
                  </>
                ) : null}
              </View>
            ) : null}
            {record.kind === "waiting-item" ? (
              <SentQuestionReference
                record={record}
                sentMessage={props.sentMessage}
                fallback={<SentRecordSections record={record} />}
              />
            ) : null}
            {record.kind === "response" ? <SentRecordSections record={record} /> : null}
            {record.kind === "page-answer" ? (
              <View className="gap-3">
                <ContextField label="Page" value={record.title} />
                <ContextField label="Text" value={record.text} />
              </View>
            ) : null}
            {record.kind === "skill" ? (
              <View className="gap-3">
                <ContextField label="Skill" value={record.name} />
                <ContextField
                  label="Description"
                  value={props.skillDescription ?? "No description is available for this skill."}
                />
                {props.onOpenSkill ? (
                  <Button
                    label="View instructions"
                    tone="secondary"
                    onPress={props.onOpenSkill}
                    fullWidth
                  />
                ) : null}
              </View>
            ) : null}
          </>
        )}
        {attachmentRecord && "attachmentId" in attachmentRecord ? (
          <ComposerContextAttachment
            key={JSON.stringify([
              props.environmentId,
              attachmentRecord.attachmentId,
              props.attachments?.find((entry) => entry.id === attachmentRecord.attachmentId)
                ?.fileUri,
            ])}
            record={attachmentRecord}
            environmentId={props.environmentId}
            attachment={props.attachments?.find(
              (entry) => entry.id === attachmentRecord.attachmentId,
            )}
          />
        ) : null}
        {pullRequestUrl && /^https?:\/\//i.test(pullRequestUrl) ? (
          <Pressable
            accessibilityRole="link"
            onPress={() => {
              props.onClose();
              void openPullRequest(pullRequestUrl).catch(() =>
                Dialog.alert(`Could not open ${changeRequestTerm}`, "Try again when connected."),
              );
            }}
            className="rounded-xl bg-subtle p-4"
          >
            <Text className="text-foreground">Open {changeRequestTerm}</Text>
          </Pressable>
        ) : null}
        {props.onOpenAttachment ? (
          <Button
            label="Open attachment"
            tone="secondary"
            onPress={props.onOpenAttachment}
            fullWidth
          />
        ) : null}
        {props.onOpenPullRequest && !pullRequestUrl ? (
          <Button
            label={`Open ${changeRequestTerm}`}
            tone="secondary"
            onPress={props.onOpenPullRequest}
            fullWidth
          />
        ) : null}
        {props.onRemove ? (
          <Button label="Remove from draft" tone="secondary" onPress={props.onRemove} fullWidth />
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

function quoteSource({ messageId }: AssistantCitation): string {
  const page = citedHtmlPage(messageId);
  if (page) return `Page “${page.title}”`;
  const question = citedThreadQuestion(messageId);
  if (question) return `Question ${question}`;
  const answer = citedTrackedAnswer(messageId);
  return answer ? `Answer ${answer.id}` : "An agent’s reply";
}

/** A question reference in a sent message shows its question; anything else shows `fallback`. */
function SentRecordSections(props: {
  readonly record: WaitingItemContextRecord | ResponseContextRecord;
}) {
  return (
    <>
      {sentContextSections(props.record).map((section, index) =>
        section.label === null ? (
          <Text
            // oxlint-disable-next-line react/no-array-index-key -- The sections are a fixed list derived from one record.
            key={index}
            selectable
            className="text-base text-foreground"
          >
            {section.text}
          </Text>
        ) : (
          <ContextField
            // oxlint-disable-next-line react/no-array-index-key -- The sections are a fixed list derived from one record.
            key={index}
            label={section.label}
            value={section.text}
            code={section.preformatted}
          />
        ),
      )}
    </>
  );
}

function SentQuestionReference(props: {
  readonly record: ArtifactAnswerContextRecord | WaitingItemContextRecord;
  readonly sentMessage:
    | { readonly threadRef: QuestionThreadRef; readonly messageId?: string }
    | undefined;
  readonly fallback: ReactNode;
}) {
  const questionId = sentReferenceQuestionId(props.record);
  return props.sentMessage === undefined || questionId === null ? (
    props.fallback
  ) : (
    <SentQuestionDetails
      threadRef={props.sentMessage.threadRef}
      messageId={props.sentMessage.messageId}
      questionId={questionId}
      record={props.record}
      fallback={props.fallback}
    />
  );
}
