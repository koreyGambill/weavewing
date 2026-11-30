import {
  artifactContentParts,
  type ArtifactQuestion,
  type ScopedThreadRef,
  type ThreadArtifactVersion,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { useAnswerArtifact } from "../../../state/tracked-answers";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import { QuestionText } from "../PendingUserInputCard";
import { answerArtifactView } from "./answerArtifact.logic";
import { ArtifactHtmlView } from "./ArtifactHtmlView";

const HTML_FRAME_HEIGHT = 420;

/**
 * The latest version of the artifact a tracked answer points to, read only. Mounted only while
 * shown, so its read starts on open and ends on close.
 */
export function AnswerArtifact(props: {
  readonly threadRef: ScopedThreadRef;
  readonly artifactId: string;
  /** Resolves relative file links in Markdown artifacts. */
  readonly workspaceRoot: string | null;
}) {
  const read = useAnswerArtifact(props.threadRef, props.artifactId);
  const view = answerArtifactView(read);
  switch (view.kind) {
    case "loading":
      return <Note text="Loading…" />;
    case "denied":
      return <Note text="This device can no longer read this thread." />;
    case "older-server":
      return (
        <Note text="This environment's server is too old to open artifacts here. Update it, or open the artifact on web or desktop." />
      );
    case "missing":
      return <Note text="This artifact is no longer in the thread." onRetry={read.refresh} />;
    case "failed":
      return (
        <Note text={`Could not load the artifact. ${view.message}`} onRetry={read.refresh} danger />
      );
    case "ready":
      return (
        <ArtifactVersion
          version={view.version}
          threadRef={props.threadRef}
          workspaceRoot={props.workspaceRoot}
        />
      );
  }
}

function ArtifactVersion(props: {
  readonly version: ThreadArtifactVersion;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
}) {
  const { version } = props;
  const { themeAppearance } = useAppearancePreferences();
  const markdown = (text: string) => (
    <QuestionText
      markdown={text}
      environmentId={props.threadRef.environmentId}
      threadId={props.threadRef.threadId}
      workspaceRoot={props.workspaceRoot}
      setDirection={undefined}
    />
  );
  return (
    <View className="gap-3">
      <View className="gap-0.5 px-1">
        <Text selectable className="font-t3-bold text-base text-foreground">
          {version.title}
        </Text>
        <Text className="font-sans text-xs text-foreground-muted">Version {version.version}</Text>
      </View>
      {version.format === "html" ? (
        <View
          style={{ height: HTML_FRAME_HEIGHT }}
          className="overflow-hidden rounded-2xl border border-border-subtle"
        >
          <ArtifactHtmlView
            html={version.content}
            title={version.title}
            colorScheme={themeAppearance}
          />
        </View>
      ) : (
        artifactContentParts(version.content, version.questions).map(
          ({ part, question }, index) => (
            <View key={question ? `question:${question.id}` : `tail:${index}`} className="gap-3">
              {part.trim() ? markdown(part) : null}
              {question ? <ReadOnlyQuestion question={question} markdown={markdown} /> : null}
            </View>
          ),
        )
      )}
    </View>
  );
}

function ReadOnlyQuestion(props: {
  readonly question: ArtifactQuestion;
  readonly markdown: (text: string) => ReactNode;
}) {
  const { question } = props;
  return (
    <View className="gap-2 rounded-2xl border border-border-subtle bg-card px-3.5 py-3">
      <Text selectable className="font-t3-medium text-sm text-foreground">
        {question.prompt}
      </Text>
      {question.details ? props.markdown(question.details) : null}
      {question.options.map((option) => (
        <View key={option.id} className="gap-0.5">
          <Text selectable className="font-sans text-sm text-foreground">
            {option.label}
            {question.recommendedOptionIds.includes(option.id) ? " (recommended)" : ""}
          </Text>
          {option.description ? (
            <Text selectable className="font-sans text-xs text-foreground-secondary">
              {option.description}
            </Text>
          ) : null}
        </View>
      ))}
      <Text className="font-sans text-xs text-foreground-muted">
        Answer this question on web or desktop.
      </Text>
    </View>
  );
}

function Note(props: {
  readonly text: string;
  readonly onRetry?: () => void;
  readonly danger?: boolean;
}) {
  return (
    <View className="items-start gap-2 px-1">
      <Text
        selectable
        className={
          props.danger
            ? "font-sans text-sm text-danger-foreground"
            : "font-sans text-sm text-foreground-secondary"
        }
      >
        {props.text}
      </Text>
      {props.onRetry ? <Button label="Try again" size="compact" onPress={props.onRetry} /> : null}
    </View>
  );
}
