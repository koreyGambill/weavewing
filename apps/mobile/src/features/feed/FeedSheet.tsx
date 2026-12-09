import type { Channel, EnvironmentId } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { createInboxDismissal } from "../inbox/inboxDismissal";
import type { InboxThreadTarget } from "../inbox/inbox.logic";
import type { useInboxEnvironments } from "../inbox/useInboxEnvironments";
import { FeedTimeline } from "./FeedTimeline";
import { FeedSettings } from "./FeedSettings";

type Environment = ReturnType<typeof useInboxEnvironments>[number];

export function feedEntries(environments: readonly Environment[]) {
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
  const back = () => {
    if (!settings || !channel) setSelection(null);
    setSettings(false);
  };
  return (
    <Sheet
      title={settings ? (channel ? "Channel settings" : "New channel") : (channel?.name ?? "Feed")}
      open={!leaving}
      onClose={() => dismissal.complete(afterClose ?? (() => props.onClose(null)))}
    >
      {selection ? (
        <View className="flex-row justify-between px-4">
          <Button label="Back" tone="text" onPress={back} />
          {channel && environment?.canManage && !settings ? (
            <Button label="Settings" tone="text" onPress={() => setSettings(true)} />
          ) : null}
        </View>
      ) : null}
      {settings &&
      environment &&
      environment.canManage &&
      (channel || selection?.channelId === undefined) ? (
        <FeedSettings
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
          channel={channel}
          environmentId={environment.environmentId}
          canManage={environment.canManage}
          onThread={(thread) => leave(() => props.onClose(thread))}
        />
      ) : (
        <ScrollView contentContainerClassName="gap-2 px-4 pb-8">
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
              fullWidth
              label={[
                item.name,
                props.environments.length > 1 ? host.label : null,
                item.settings.unreadDot !== "muted" && item.unreadCount
                  ? `${item.unreadCount} unread`
                  : null,
                item.settings.unreadDot !== "muted" && item.unacknowledgedCount
                  ? `${item.unacknowledgedCount} to acknowledge`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              onPress={() =>
                setSelection({ environmentId: host.environmentId, channelId: item.id })
              }
            />
          ))}
          {props.environments.some((item) => item.legacy) ? (
            <Button label="Alerts from older servers" onPress={() => leave(props.onLegacy)} />
          ) : null}
          {props.environments.some((item) => AsyncResult.isInitial(item.channels)) ? (
            <Text>Loading channels…</Text>
          ) : null}
          {props.environments.some(
            (item) => !item.legacy && AsyncResult.isFailure(item.channels),
          ) ? (
            <Text>Could not load channels.</Text>
          ) : null}
          {props.environments.length === 0 ? (
            <Text>Connect to an environment to see its Feed.</Text>
          ) : null}
        </ScrollView>
      )}
    </Sheet>
  );
}
