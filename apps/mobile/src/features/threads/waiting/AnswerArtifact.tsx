import {
  artifactContentParts,
  type ArtifactQuestion,
  type ScopedThreadRef,
  type ThreadArtifactVersion,
} from "@weave/contracts";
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
import { ArtifactAnswerEditor } from "./ArtifactAnswerEditor";
import { ArtifactHtmlView } from "./ArtifactHtmlView";

/**
 * An artifact a tracked answer or the Artifacts index points to, opening on its latest version
 * with controls to step through earlier ones. Questions a latest Markdown version embeds can be
 * answered; earlier versions are read only. Mounted only while shown, so its reads start on open
 * and end on close.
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
  // Keep the last known latest version when a new read has yet to settle.
  const [chosen, setChosen] = useState<{
    readonly version: number | null;
    readonly latest: number;
  }>();
  const version = chosen?.version ?? null;
  const read = useAnswerArtifact(props.threadRef, props.artifactId, version ?? undefined);
  const view = artifactVersionView(read, version);
  const lastKnownLatest = chosen?.latest ?? null;
  const latest = version === null && view.kind === "ready" ? view.version.version : lastKnownLatest;
  if (version === null && latest !== null && latest !== lastKnownLatest) {
    setChosen({ version, latest });
  }
  const nav = artifactVersionNav(version, latest);
  const show = (next: number | null) => {
    if (latest !== null) setChosen({ version: next, latest });
  };
  let body: ReactNode;
  switch (view.kind) {
    case "loading":
      body = <Note text="Loading…" />;
      break;
    case "denied":
      return <Note text="This device can no longer read this thread." />;
    case "older-server":
      return (
        <Note text="This environment's server is too old to open artifacts here. Update it, or open the artifact on web or desktop." />
      );
    case "missing":
      body = (
        <Note
          text={
            version === null
              ? "This artifact is no longer in the thread."
              : `Version ${version} of this artifact could not be found.`
          }
          onRetry={read.refresh}
        />
      );
      break;
    case "failed":
      body = (
        <Note text={`Could not load the artifact. ${view.message}`} onRetry={read.refresh} danger />
      );
      break;
    case "ready":
      body = (
        <ArtifactVersion
          version={view.version}
          artifactId={props.artifactId}
          latest={version === null}
          showVersionLabel={nav === null}
          threadRef={props.threadRef}
          workspaceRoot={props.workspaceRoot}
          onShowLatest={read.refresh}
        />
      );
      break;
  }
  return (
    <View className="gap-3">
      {nav ? <VersionControls nav={nav} latestKnown={view.kind === "ready"} onShow={show} /> : null}
      {body}
    </View>
  );
}

function VersionControls(props: {
  readonly nav: ArtifactVersionNav;
  readonly latestKnown: boolean;
  readonly onShow: (version: number | null) => void;
}) {
  const { nav } = props;
  return (
    <View className="gap-2 px-1">
      <Text className="font-sans text-xs text-foreground-muted">
        {nav.isLatest
          ? props.latestKnown
            ? `Version ${nav.current}, the latest`
            : "Latest version"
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
  readonly artifactId: string;
  /** Shown unpinned as the latest version, the only one whose questions can be answered. */
  readonly latest: boolean;
  readonly showVersionLabel: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly onShowLatest: () => void;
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
        <Text selectable className="font-weave-bold text-base text-foreground">
          {version.title}
        </Text>
        {props.showVersionLabel ? (
          <Text className="font-sans text-xs text-foreground-muted">Version {version.version}</Text>
        ) : null}
      </View>
      {version.format === "html" ? (
        <ArtifactHtmlView
          html={version.content}
          title={version.title}
          colorScheme={themeAppearance}
        />
      ) : props.latest && version.questions.length > 0 ? (
        <ArtifactAnswerEditor
          // Unsaved edits belong to one version; a newer one starts clean.
          key={version.version}
          threadRef={props.threadRef}
          artifactId={props.artifactId}
          version={version}
          markdown={markdown}
          onShowLatest={props.onShowLatest}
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
      <Text selectable className="font-weave-medium text-sm text-foreground">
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
        Earlier versions are read only. Answer on the latest version.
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
