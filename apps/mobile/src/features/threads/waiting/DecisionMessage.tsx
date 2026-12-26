import type { ComposerContextRecord, GoalDecisionMessage } from "@weave/contracts";
import { renderAssistantCitationsAsText } from "@weave/shared/assistantCitations";
import { replaceComposerContextReferences } from "@weave/shared/composerContextReferences";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../../native/SelectableMarkdownText";
import { enrichedContextLinkCustomization } from "../../../native/useEnrichedLinkVariants";
import { useLiveThreadLinkLabels } from "../../../state/entities";
import { useMarkdownPreviewStyles } from "../../files/FileMarkdownPreview";
import { loadPendingRemoteMedia, useRemoteMediaImageSource } from "../remoteMediaConsent";

/** About five lines; a message folds once it is well past that. */
const FOLDED_HEIGHT = 110;
const FOLDS_FROM = 150;

function MessageText(props: {
  readonly text: string;
  readonly message: GoalDecisionMessage;
  readonly records?: ReadonlyArray<ComposerContextRecord>;
}) {
  const { records = [] } = props;
  const styles = useMarkdownPreviewStyles();
  const resolveImageSource = useRemoteMediaImageSource(props.message.thread.environmentId);
  const text = useLiveThreadLinkLabels(
    replaceComposerContextReferences(
      renderAssistantCitationsAsText(props.text),
      ({ kind, contextId, label }) => `[${label}](weave-context://v1/${kind}/${contextId})`,
    ),
    props.message.thread.environmentId,
  );
  return (
    <SelectableMarkdownText
      markdown={text}
      textStyle={styles.nativeTextStyle}
      preserveSoftBreaks
      resolveImageSource={resolveImageSource}
      onImagePress={loadPendingRemoteMedia}
      linkCustomization={(href) => enrichedContextLinkCustomization(href, records)}
      onLinkPress={(href) => {
        if (/^https?:/i.test(href)) void tryOpenExternalUrl(href, "markdown-link");
      }}
    />
  );
}

/** The user's message behind a decision, drawn as the chat draws it and folded where it is long. */
export function DecisionMessage(props: { readonly message: GoalDecisionMessage }) {
  const { message } = props;
  const { text, context, attachments, answers } = message;
  const [height, setHeight] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const folds = height > FOLDS_FROM;
  return (
    <View>
      <View
        className="overflow-hidden rounded-xl border border-border px-3 py-2"
        style={folds && !expanded ? { maxHeight: FOLDED_HEIGHT } : undefined}
      >
        <View
          className="gap-2"
          onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
          style={{ flexShrink: 0 }}
        >
          {text.trim() === "" ? null : (
            <MessageText
              text={text}
              message={message}
              {...(context ? { records: context.records } : {})}
            />
          )}
          {answers.map(({ question, choice, note }) => (
            <View key={JSON.stringify([question, choice, note])} className="gap-1">
              <Text className="text-xs text-foreground-muted">{question}</Text>
              {choice === "" ? null : (
                <Text className="font-weave-medium text-sm text-foreground">{choice}</Text>
              )}
              {note.trim() === "" ? null : <MessageText text={note} message={message} />}
            </View>
          ))}
          {attachments.length > 0 ? (
            <Text className="text-xs text-foreground-muted">
              Attached: {attachments.map(({ name }) => name).join(", ")}
            </Text>
          ) : null}
        </View>
      </View>
      {folds ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          className="min-h-11 justify-center self-start"
          onPress={() => setExpanded(!expanded)}
        >
          <Text className="text-xs text-primary-text">
            {expanded ? "Show less" : "Show full message"}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
