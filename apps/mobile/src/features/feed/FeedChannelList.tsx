import type { Channel } from "@weave/contracts";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useLargeText } from "../../components/ui/useLargeText";
import { cn } from "../../lib/cn";
import type { feedSections } from "./feed.logic";

/** One line of the Feed sheet: a name, what it belongs to, and what waits there. */
export function FeedRow(props: {
  readonly name: string;
  readonly detail?: string | undefined;
  readonly icon?: AppSymbolName | undefined;
  readonly count?: { readonly value: number; readonly words: string; readonly needsYou: boolean };
  readonly quiet?: boolean;
  readonly first: boolean;
  readonly onPress: () => void;
}) {
  const largeText = useLargeText();
  const { count } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.name}${props.detail === undefined ? "" : ` on ${props.detail}`}${count === undefined ? "" : `, ${count.words}`}`}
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
            count?.needsYou ? "accent-warning-foreground" : "accent-foreground-muted"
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
      </View>
      {count === undefined ? null : (
        <View
          className={cn(
            "min-w-7 items-center rounded-full px-2 py-0.5",
            count.needsYou ? "bg-warning/20" : "bg-primary/15",
          )}
        >
          <Text
            className={cn(
              "font-weave-bold text-sm tabular-nums",
              count.needsYou ? "text-warning-foreground" : "text-primary-text",
            )}
          >
            {count.value > 999 ? "999+" : count.value}
          </Text>
        </View>
      )}
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}

export function FeedRows(props: { readonly children: ReactNode }) {
  return <View className="overflow-hidden rounded-2xl bg-secondary">{props.children}</View>;
}

/** The channels of every computer, what needs the user first. */
export function FeedChannelList<
  Host extends { readonly environmentId: string; readonly label: string },
>(props: {
  readonly sections: ReturnType<
    typeof feedSections<{ readonly channel: Channel; readonly environment: Host }>
  >;
  readonly showsComputer: boolean;
  readonly onOpen: (host: Host, channel: Channel) => void;
}) {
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
            detail={props.showsComputer ? environment.label : undefined}
            icon={channel.kind === "alerts" ? "bell" : undefined}
            {...(need.kind === "quiet"
              ? { quiet: true }
              : {
                  count: {
                    value: need.count,
                    words: `${need.count} ${need.kind === "unread" ? "unread" : "to acknowledge"}`,
                    needsYou: need.kind === "acknowledge",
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
