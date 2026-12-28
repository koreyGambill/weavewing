import type { Channel, EnvironmentId } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { Sheet } from "../../components/ui/Sheet";
import { createInboxDismissal } from "../inbox/inboxDismissal";
import type { InboxThreadTarget } from "../inbox/inbox.logic";
import type { useInboxEnvironments } from "../inbox/useInboxEnvironments";
import { FeedTimeline } from "./FeedTimeline";
import { FeedSettings } from "./FeedSettings";

import type { OfflineFeed } from "./feed.logic";
import { feedChannelCount, offlineFeedText } from "./feedLabels";

import { inboxSignal } from "../inbox/inbox.logic";

type Environment = ReturnType<typeof useInboxEnvironments>[number];

function feedEntries(environments: readonly Environment[]) {
  return environments
    .flatMap((environment) =>
      AsyncResult.getOrElse(environment.channels, () => []).map((channel) => ({
        environment,
        channel,
      })),
    )
    .sort(
      (left, right) =>
        Number(right.channel.kind === "alerts") - Number(left.channel.kind === "alerts"),
    );
}

export function FeedSheet(props: {
  environments: readonly Environment[];
  offline: ReadonlyArray<OfflineFeed>;
  onClose: (thread: InboxThreadTarget | null) => void;
  onLegacy: () => void;
}) {
  const [selection, setSelection] = useState<{
    environmentId: EnvironmentId;
    channelId?: Channel["id"];
  } | null>(null);
  const [settings, setSettings] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [dismissal] = useState(createInboxDismissal);
  const [afterClose, setAfterClose] = useState<(() => void) | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- dispose the native sheet dismissal fallback
  useEffect(() => dismissal.dispose, [dismissal]);
  const leave = (action: () => void) => {
    setAfterClose(() => action);
    setLeaving(true);
    dismissal.arm(action);
  };
  const entries = feedEntries(props.environments);
  const environment = props.environments.find(
    (item) => item.environmentId === selection?.environmentId,
  );
  const channel = entries.find(
    (item) => item.environment === environment && item.channel.id === selection?.channelId,
  )?.channel;
  const showSettings =
    settings &&
    environment?.canManage &&
    (channel !== undefined || selection?.channelId === undefined);
  const legacyHosts = props.environments.filter((item) => item.legacy);
  const legacyUnread = inboxSignal(legacyHosts).unread;
  const back = () => {
    if (!settings || !channel) setSelection(null);
    setSettings(false);
  };
  const nested = channel !== undefined || showSettings;
  // The iOS sheet header is translucent, so on the settings page this row scrolls beneath it.
  const navigation = nested ? (
    <View className="flex-row justify-between">
      <Button label="Back" tone="text" onPress={back} />
      {channel && environment?.canManage && !settings ? (
        <Button label="Settings" tone="text" onPress={() => setSettings(true)} />
      ) : null}
    </View>
  ) : null;
  return (
    <Sheet
      title={
        showSettings ? (channel ? "Channel settings" : "New channel") : (channel?.name ?? "Feed")
      }
      open={!leaving}
      onClose={() => dismissal.complete(afterClose ?? (() => props.onClose(null)))}
      onBack={nested ? back : undefined}
    >
      {showSettings && environment ? (
        <FeedSettings
          navigation={navigation}
          environmentId={environment.environmentId}
          channel={channel}
          onDone={back}
          onDelete={() => {
            setSelection(null);
            setSettings(false);
          }}
        />
      ) : channel && environment ? (
        <FeedTimeline
          key={`${environment.environmentId}:${channel.id}`}
          navigation={navigation}
          channel={channel}
          environmentId={environment.environmentId}
          canManage={environment.canManage}
          onThread={(thread) => leave(() => props.onClose(thread))}
        />
      ) : (
        <FitSheet header={null} contentContainerClassName="gap-2 px-4 pt-2">
          {props.environments
            .filter((item) => AsyncResult.isSuccess(item.channels) && item.canManage)
            .map((item) => (
              <Button
                key={item.environmentId}
                label={
                  props.environments.length > 1 ? `New channel · ${item.label}` : "New channel"
                }
                onPress={() => {
                  setSelection({ environmentId: item.environmentId });
                  setSettings(true);
                }}
              />
            ))}
          {entries.map(({ channel: item, environment: host }) => (
            <Button
              key={`${host.environmentId}:${item.id}`}
              {...(item.kind === "alerts" ? { icon: "bell" as const } : {})}
              fullWidth
              label={[
                item.name,
                props.environments.length > 1 ? host.label : null,
                feedChannelCount(item),
              ]
                .filter(Boolean)
                .join(" · ")}
              onPress={() =>
                setSelection({ environmentId: host.environmentId, channelId: item.id })
              }
            />
          ))}
          {legacyHosts.length > 0 ? (
            <Button
              label={
                legacyUnread > 0
                  ? `Alerts from older servers · ${legacyUnread} unread`
                  : "Alerts from older servers"
              }
              onPress={() => leave(props.onLegacy)}
            />
          ) : null}
          {props.environments.some((item) => AsyncResult.isInitial(item.channels)) ? (
            <Text>Loading channels…</Text>
          ) : null}
          {props.environments.some(
            (item) => !item.legacy && AsyncResult.isFailure(item.channels),
          ) ? (
            <Text>Could not load channels.</Text>
          ) : null}
          {props.offline.map((feed) => (
            <Text key={feed.environmentId}>{offlineFeedText(feed)}</Text>
          ))}
          {props.environments.length === 0 && props.offline.length === 0 ? (
            <Text>Connect to an environment to see its Feed.</Text>
          ) : null}
        </FitSheet>
      )}
    </Sheet>
  );
}
