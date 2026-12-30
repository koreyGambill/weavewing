import type { Channel, EnvironmentId } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useState } from "react";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { Sheet } from "../../components/ui/Sheet";
import { createInboxDismissal } from "../inbox/inboxDismissal";
import type { InboxThreadTarget } from "../inbox/inbox.logic";
import type { useInboxEnvironments } from "../inbox/useInboxEnvironments";
import { FeedTimeline, type FeedPage } from "./FeedTimeline";
import { FeedSettings } from "./FeedSettings";

import { FeedChannelList, FeedRow, FeedRows } from "./FeedChannelList";
import { feedSections, type OfflineFeed } from "./feed.logic";
import { feedMuteItems } from "./feedMute";
import { FeedUnsentText } from "./FeedUnsentText";
import { useUnsentFeedTexts } from "./feedUnsent";
import { offlineFeedText } from "./feedLabels";

import { inboxSignal } from "../inbox/inbox.logic";

type Environment = ReturnType<typeof useInboxEnvironments>[number];

/** Names of channels seen since the app started, for when their computer is away. */
let seenNames: ReadonlyMap<string, string> = new Map();
// Alerts have the same id on every computer.
const channelKey = (environmentId: EnvironmentId, channelId: Channel["id"]) =>
  `${environmentId}:${channelId}`;

const feedEntries = (environments: readonly Environment[]) =>
  environments.flatMap((environment) =>
    AsyncResult.getOrElse(environment.channels, () => []).map((channel) => ({
      environment,
      channel,
    })),
  );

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
  const [page, setPage] = useState<FeedPage | null>(null);
  const [choosingHost, setChoosingHost] = useState(false);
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
  const live = entries.find(
    (item) => item.environment === environment && item.channel.id === selection?.channelId,
  );
  // A computer that goes away takes its channels from the list, but not the one being read or
  // written in: that one stays as it was last seen.
  const [kept, setKept] = useState<ReturnType<typeof feedEntries>[number] | null>(null);
  if (live && (live.channel !== kept?.channel || live.environment !== kept.environment))
    setKept(live);
  const away = environment === undefined || !AsyncResult.isSuccess(environment.channels);
  // One deleted while something is written in it stays too, so the text can be copied.
  const gone = !live && !away && page !== null;
  const shown =
    live ??
    ((away || gone) &&
    kept?.channel.id === selection?.channelId &&
    kept?.environment.environmentId === selection?.environmentId
      ? kept
      : null);
  const channel = shown?.channel;
  const unsent = useUnsentFeedTexts();
  // Those without a row of their own: the channel's computer is away, or the channel was deleted.
  const stranded = unsent.filter(({ environmentId, channelId }) => {
    const host = props.environments.find((item) => item.environmentId === environmentId);
    return host === undefined
      ? props.offline.some((item) => item.environmentId === environmentId)
      : AsyncResult.isSuccess(host.channels) &&
          !entries.some((item) => item.environment === host && item.channel.id === channelId);
  });
  const unsentShown = shown
    ? undefined
    : stranded.find(
        (text) =>
          text.environmentId === selection?.environmentId &&
          text.channelId === selection.channelId &&
          text.page === page,
      );
  const [names, setNames] = useState(seenNames);
  const current = entries.map(
    ({ environment: host, channel: { id, name } }) =>
      [channelKey(host.environmentId, id), name] as const,
  );
  if (current.some(([key, name]) => names.get(key) !== name))
    setNames(new Map([...names, ...current]));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- keeps the names for the next time the sheet opens
  useEffect(() => {
    seenNames = names;
  }, [names]);
  // The form of a new channel stays while its computer is away, with what was typed in it.
  const createsChannel =
    settings &&
    selection !== null &&
    selection.channelId === undefined &&
    environment?.canManage !== false;
  const showSettings =
    createsChannel || (settings && channel !== undefined && environment?.canManage === true);
  const legacyHosts = props.environments.filter((item) => item.legacy);
  const legacyUnread = inboxSignal(legacyHosts).unread;
  const back = () => {
    if (page !== null && !settings && !unsentShown) {
      setPage(typeof page === "object" ? page.back : null);
      return;
    }
    if (!settings || !channel) {
      setSelection(null);
      setPage(null);
    }
    setSettings(false);
    setChoosingHost(false);
  };
  const creatable = props.environments.filter(
    (item) => AsyncResult.isSuccess(item.channels) && item.canManage,
  );
  const createOn = (host: Environment) => {
    setChoosingHost(false);
    setSelection({ environmentId: host.environmentId });
    setSettings(true);
  };
  const nested = channel !== undefined || unsentShown !== undefined || showSettings || choosingHost;
  const headerAction = (() => {
    if (showSettings || choosingHost || page !== null) return undefined;
    if (channel !== undefined || creatable.length === 0) return undefined;
    return {
      icon: "plus" as const,
      accessibilityLabel: "New channel",
      onPress: () => (creatable.length === 1 ? createOn(creatable[0]!) : setChoosingHost(true)),
    };
  })();
  const headerMenu =
    channel !== undefined && environment?.canManage && !showSettings && page === null
      ? {
          icon: "ellipsis" as const,
          title: `More for ${channel.name}`,
          items: [
            {
              id: "settings",
              title: "Settings",
              icon: "gearshape",
              onPress: () => setSettings(true),
            },
            ...feedMuteItems(environment, channel),
          ],
        }
      : undefined;
  return (
    <Sheet
      title={
        showSettings
          ? channel
            ? "Channel settings"
            : "New channel"
          : choosingHost
            ? "New channel"
            : channel !== undefined && page !== null
              ? page === "new"
                ? "New post"
                : typeof page === "object"
                  ? channel.name
                  : "Answers"
              : (channel?.name ?? (unsentShown ? "Not sent" : "Channels"))
      }
      action={headerAction}
      menu={headerMenu}
      open={!leaving}
      onClose={() => dismissal.complete(afterClose ?? (() => props.onClose(null)))}
      {...(nested
        ? {
            onBack: back,
            backLabel:
              typeof page === "object" && page?.back != null
                ? "Back to the answers"
                : (showSettings || page !== null) && channel
                  ? "Back to the posts"
                  : "Back to Channels",
          }
        : {})}
    >
      {showSettings && selection ? (
        <FeedSettings
          environmentId={selection.environmentId}
          channel={channel}
          onDone={back}
          onDelete={() => {
            setSelection(null);
            setSettings(false);
          }}
        />
      ) : shown ? (
        <FeedTimeline
          key={`${shown.environment.environmentId}:${shown.channel.id}`}
          channel={shown.channel}
          environmentId={shown.environment.environmentId}
          canManage={shown.environment.canManage}
          connected={environment !== undefined}
          gone={gone}
          page={page}
          onPage={setPage}
          onThread={(thread) => leave(() => props.onClose(thread))}
        />
      ) : unsentShown ? (
        <FeedUnsentText
          unsent={unsentShown}
          channelDeleted={environment !== undefined}
          onDeleted={back}
        />
      ) : choosingHost ? (
        <FitSheet header={null} contentContainerClassName="gap-3 px-4 pt-2">
          <Text className="px-1 text-sm text-foreground-secondary">
            {creatable.length > 0
              ? "On which computer should it be?"
              : "No computer is connected right now."}
          </Text>
          <FeedRows>
            {creatable.map((host, index) => (
              <FeedRow
                key={host.environmentId}
                name={host.label}
                first={index === 0}
                onPress={() => createOn(host)}
              />
            ))}
          </FeedRows>
        </FitSheet>
      ) : (
        <FitSheet header={null} contentContainerClassName="gap-5 px-4 pt-2">
          <FeedChannelList
            sections={feedSections(entries)}
            showsComputer={props.environments.length + props.offline.length > 1}
            unsent={unsent}
            onOpen={(host, item) => {
              setPage(null);
              setSelection({ environmentId: host.environmentId, channelId: item.id });
            }}
          />
          {stranded.length > 0 ? (
            <FeedRows>
              {stranded.map((text, index) => {
                const name =
                  names.get(channelKey(text.environmentId, text.channelId)) ??
                  (text.page === "new" ? "New post" : "Answer");
                return (
                  <FeedRow
                    key={`${channelKey(text.environmentId, text.channelId)}:${text.page}`}
                    name={name}
                    detail={text.text}
                    spoken={`${name}: ${text.text}`}
                    unsent
                    first={index === 0}
                    onPress={() => {
                      setSelection({
                        environmentId: text.environmentId,
                        channelId: text.channelId,
                      });
                      setPage(text.page);
                    }}
                  />
                );
              })}
            </FeedRows>
          ) : null}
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
            <Text>Connect to an environment to see its channels.</Text>
          ) : null}
        </FitSheet>
      )}
    </Sheet>
  );
}
