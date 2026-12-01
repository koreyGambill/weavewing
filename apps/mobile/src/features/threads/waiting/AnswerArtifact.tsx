import {
  artifactContentParts,
  type ArtifactQuestion,
  type ScopedThreadRef,
  type ThreadArtifactVersion,
} from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { useAnswerArtifact } from "../../../state/tracked-answers";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import { QuestionText } from "../PendingUserInputCard";
import {
  artifactVersionNav,
  artifactVersionView,
  type ArtifactVersionNav,
} from "./answerArtifact.logic";
import { ArtifactHtmlView } from "./ArtifactHtmlView";

/**
 * An artifact a tracked answer or the Artifacts index points to, read only, opening on its latest
 * version with controls to step through earlier ones. Mounted only while shown, so its read starts
 * on open and ends on close.
 */
export function AnswerArtifact(props: {
  readonly threadRef: ScopedThreadRef;
  readonly artifactId: string;
  /** Resolves relative file links in Markdown artifacts. */
  readonly workspaceRoot: string | null;
}) {
  // A different artifact starts again at its own latest version.
  const identity = JSON.stringify([
    props.threadRef.environmentId,
    props.threadRef.threadId,
    props.artifactId,
  ]);
  return <ArtifactBrowser key={identity} {...props} />;
}

function ArtifactBrowser(props: {
  readonly threadRef: ScopedThreadRef;
  readonly artifactId: string;
  readonly workspaceRoot: string | null;
}) {
  // Unset while the latest version is shown; `latest` is the one seen when leaving it.
  const [chosen, setChosen] = useState<{ readonly version: number; readonly latest: number }>();
  const read = useAnswerArtifact(props.threadRef, props.artifactId, chosen?.version);
  const view = artifactVersionView(read, chosen?.version ?? null);
  const latest = chosen?.latest ?? (view.kind === "ready" ? view.version.version : null);
  const nav = artifactVersionNav(chosen?.version ?? null, latest);
  const show = (version: number | null) =>
    setChosen(version === null || latest === null ? undefined : { version, latest });
  const controls = nav ? <VersionControls nav={nav} onShow={show} /> : null;
  switch (view.kind) {
    case "loading":
      return <Note text="Loading…" controls={controls} />;
    case "denied":
      return <Note text="This device can no longer read this thread." />;
    case "older-server":
      return (
        <Note text="This environment's server is too old to open artifacts here. Update it, or open the artifact on web or desktop." />
      );
    case "missing":
      return chosen === undefined ? (
        <Note text="This artifact is no longer in the thread." onRetry={read.refresh} />
      ) : (
        <Note
          text={`Version ${chosen.version} of this artifact could not be found.`}
          onRetry={read.refresh}
          controls={controls}
        />
      );
    case "failed":
      return (
        <Note
          text={`Could not load the artifact. ${view.message}`}
          onRetry={read.refresh}
          controls={controls}
          danger
        />
      );
    case "ready":
      return (
        <ArtifactVersion
          version={view.version}
          controls={controls}
          threadRef={props.threadRef}
          workspaceRoot={props.workspaceRoot}
        />
      );
  }
}

function VersionControls(props: {
  readonly nav: ArtifactVersionNav;
  readonly onShow: (version: number | null) => void;
}) {
  const { nav } = props;
  return (
    <View className="gap-2">
      <Text className="font-sans text-xs text-foreground-muted">
        {nav.isLatest
          ? `Version ${nav.current}, the latest`
          : `Version ${nav.current} of ${nav.latest}`}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        <Button
          label="Older"
          accessibilityLabel="Show older version"
          size="compact"
          disabled={nav.older === undefined}
          onPress={() => {
            if (nav.older !== undefined) props.onShow(nav.older);
          }}
        />
        <Button
          label="Newer"
          accessibilityLabel="Show newer version"
          size="compact"
          disabled={nav.newer === undefined}
          onPress={() => {
            if (nav.newer !== undefined) props.onShow(nav.newer);
          }}
        />
        <Button
          label="Latest"
          accessibilityLabel="Show latest version"
          size="compact"
          disabled={nav.isLatest}
          onPress={() => props.onShow(null)}
        />
      </View>
    </View>
  );
}

function ArtifactVersion(props: {
  readonly version: ThreadArtifactVersion;
  /** Replaces the plain version label when the artifact has more than one version. */
  readonly controls: ReactNode;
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
        {props.controls ?? (
          <Text className="font-sans text-xs text-foreground-muted">Version {version.version}</Text>
        )}
      </View>
      {version.format === "html" ? (
        <ArtifactHtmlView
          html={version.content}
          title={version.title}
          colorScheme={themeAppearance}
        />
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
  readonly controls?: ReactNode;
}) {
  return (
    <View className="items-start gap-2 px-1">
      {props.controls}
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
