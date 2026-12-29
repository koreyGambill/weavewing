import type { Channel, EnvironmentId } from "@weave/contracts";
import { isChannelMuted } from "@weave/shared/channelMute";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useLargeText } from "../../components/ui/useLargeText";
import { Menu } from "../../components/ui/Menu";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import {
  findAppBarMenuItem,
  menuActionsFromAppBarItems,
} from "../../components/ui/menuActionItems";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { feedMutedText, feedMuteItems } from "./feedMute";
import type { feedSections } from "./feed.logic";
import type { UnsentFeedText } from "./feedUnsent";

const COUNT_TONE = { acknowledge: "needs-you", unread: "new", quiet: "quiet" } as const;
const COUNT_STYLE = {
  "needs-you": { pill: "bg-adaptive-amber-500-a12-a16", text: "text-warning-foreground" },
  new: { pill: "bg-primary/15", text: "text-primary-text" },
  quiet: { pill: "bg-subtle", text: "text-foreground-muted" },
};

/** One line of the Feed sheet: a name, what it belongs to, and what waits there. */
export function FeedRow(props: {
  readonly name: string;
  readonly detail?: string | undefined;
  /** What a screen reader says in place of the name and the detail. */
  readonly spoken?: string;
  readonly icon?: AppSymbolName | undefined;
  readonly count?: {
    readonly value: number;
    readonly words: string;
    readonly tone: "needs-you" | "new" | "quiet";
  };
  readonly quiet?: boolean;
  /** Something written there has not been sent. */
  readonly unsent?: boolean;
  readonly muted?: boolean;
  /** Opens with a long press. */
  readonly menu?: readonly AppBarMenuItem[] | undefined;
  readonly first: boolean;
  readonly onPress: () => void;
}) {
  const largeText = useLargeText();
  const { count } = props;
  const { menu } = props;
  const unsent = props.unsent ? (
    <Text className="font-weave-medium text-xs text-foreground">Not sent</Text>
  ) : null;
  const row = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.spoken ?? `${props.name}${props.detail === undefined ? "" : ` on ${props.detail}`}`}${count === undefined ? "" : `, ${count.words}`}${props.unsent ? ", not sent" : ""}`}
      {...(menu === undefined ? {} : { accessibilityHint: "Touch and hold for more." })}
      onPress={props.onPress}
      className={cn(
        "min-h-14 flex-row items-center gap-3 px-4 py-2.5 active:bg-subtle",
        !props.first && "border-t border-border",
      )}
    >
      {props.icon === undefined ? null : (
        <SymbolView
          name={props.icon}
          size={17}
          tintColorClassName={
            count?.tone === "needs-you" ? "accent-warning-foreground" : "accent-foreground-muted"
          }
        />
      )}
      <View className="min-w-0 flex-1">
        <Text
          numberOfLines={largeText ? undefined : 1}
          className={
            props.quiet
              ? "font-sans text-base text-foreground-secondary"
              : "font-weave-medium text-base text-foreground"
          }
        >
          {props.name}
        </Text>
        {props.detail === undefined ? null : (
          <Text
            numberOfLines={largeText ? undefined : 1}
            className="font-sans text-xs text-foreground-muted"
          >
            {props.detail}
          </Text>
        )}
        {largeText ? unsent : null}
      </View>
      {largeText ? null : unsent}
      {props.muted ? (
        <SymbolView name="bell.slash" size={14} tintColorClassName="accent-foreground-muted" />
      ) : null}
      {count === undefined ? null : (
        <View
          className={cn(
            "min-w-7 items-center rounded-full px-2 py-0.5",
            COUNT_STYLE[count.tone].pill,
          )}
        >
          <Text
            className={cn("font-weave-bold text-sm tabular-nums", COUNT_STYLE[count.tone].text)}
          >
            {count.value > 999 ? "999+" : count.value}
          </Text>
        </View>
      )}
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
  return menu === undefined ? (
    row
  ) : (
    <Menu
      shouldOpenOnLongPress
      title={props.name}
      actions={menuActionsFromAppBarItems(menu)}
      onPressAction={({ nativeEvent }) => findAppBarMenuItem(menu, nativeEvent.event)?.onPress()}
    >
      {row}
    </Menu>
  );
}

export function FeedRows(props: { readonly children: ReactNode }) {
  return <View className="overflow-hidden rounded-2xl bg-secondary">{props.children}</View>;
}

/** The channels of every computer, what needs the user first. */
export function FeedChannelList<
  Host extends {
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly canManage: boolean;
    readonly hasMuteTimes: boolean;
  },
>(props: {
  readonly sections: ReturnType<
    typeof feedSections<{ readonly channel: Channel; readonly environment: Host }>
  >;
  readonly showsComputer: boolean;
  readonly unsent: ReadonlyArray<UnsentFeedText>;
  readonly onOpen: (host: Host, channel: Channel) => void;
}) {
  const now = new Date(useNowMinuteMs());
  return props.sections.map((section) => (
    <View key={section.kind} className="gap-2">
      <Text
        accessibilityRole="header"
        className={cn(
          "px-1 font-weave-bold text-sm",
          section.kind === "acknowledge" ? "text-warning-foreground" : "text-foreground-secondary",
        )}
      >
        {section.title}
      </Text>
      <FeedRows>
        {section.rows.map(({ channel, environment, need }, index) => (
          <FeedRow
            key={`${environment.environmentId}:${channel.id}`}
            name={channel.name}
            // Its end stands first, because a long computer name is cut off.
            detail={
              [feedMutedText(channel, now), props.showsComputer ? environment.label : null]
                .filter(Boolean)
                .join(" · ") || undefined
            }
            spoken={[
              props.showsComputer ? `${channel.name} on ${environment.label}` : channel.name,
              feedMutedText(channel, now)?.replace("Muted", "muted"),
            ]
              .filter(Boolean)
              .join(", ")}
            muted={isChannelMuted(channel)}
            menu={environment.canManage ? feedMuteItems(environment, channel) : undefined}
            icon={channel.kind === "alerts" ? "bell" : undefined}
            quiet={need.section === "quiet"}
            unsent={props.unsent.some(
              (text) =>
                text.environmentId === environment.environmentId && text.channelId === channel.id,
            )}
            {...(need.count === 0
              ? {}
              : {
                  count: {
                    value: need.count,
                    words: `${need.count} ${need.acknowledges ? "to acknowledge" : "unread"}`,
                    tone: COUNT_TONE[need.section],
                  },
                })}
            first={index === 0}
            onPress={() => props.onOpen(environment, channel)}
          />
        ))}
      </FeedRows>
    </View>
  ));
}
