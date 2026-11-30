import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  FIXED_THREAD_ROW_ITEMS,
  moveThreadRowItem,
  orderedThreadRowItems,
  resolveThreadRowPlacement,
  setThreadRowPlacement,
  THREAD_ROW_PLACEMENTS,
  type ThreadRowItem,
} from "@t3tools/client-runtime/state/sidebar-row-items";
import { AsyncResult } from "effect/reactivity";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "../../state/preferences";
import { threadRowDetailsLineEnabled } from "../threads/thread-row-layout";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const NO_PLACEMENTS: Readonly<Record<string, string>> = {};
const NO_ORDER: readonly string[] = [];

/** The details line, title wrapping, and where each thread row item shows, on this device. */
export function ThreadRowSettingsSection() {
  const result = useAtomValue(mobilePreferencesAtom);
  const save = useAtomSet(updateMobilePreferencesAtom);
  const preferences = AsyncResult.isSuccess(result) ? result.value : null;
  const ready = preferences !== null && !result.waiting;
  const placements = preferences?.threadRowItems ?? NO_PLACEMENTS;
  const order = preferences?.threadRowItemOrder ?? NO_ORDER;
  const detailsLine = threadRowDetailsLineEnabled(preferences);
  const items = orderedThreadRowItems(order);

  return (
    <>
      <SettingsSection title="Thread rows">
        <SettingsSwitchRow
          label="Details line"
          subtitle="Show a second line under each thread with the items placed on it below."
          value={detailsLine}
          disabled={!ready}
          onValueChange={(value) => save({ threadRowDetailsLine: value })}
        />
        <View className="border-t border-border-subtle">
          <SettingsSwitchRow
            label="Wrap thread titles"
            subtitle="Show long titles in full instead of cutting them off after two lines."
            value={preferences?.threadTitleWrap === true}
            disabled={!ready}
            onValueChange={(value) => save({ threadTitleWrap: value })}
          />
        </View>
      </SettingsSection>
      <SettingsSection
        title="Thread row items"
        footer="Tap an item to choose its line or move it. Thread details show every item."
      >
        {FIXED_THREAD_ROW_ITEMS.map((item) => (
          <SettingsSwitchRow
            key={item.id}
            label={item.label}
            value={resolveThreadRowPlacement(placements, item) !== "hidden"}
            disabled={!ready}
            onValueChange={(value) =>
              save({
                transform: (current) => ({
                  threadRowItems: setThreadRowPlacement(
                    current.threadRowItems ?? NO_PLACEMENTS,
                    item,
                    value ? "title" : "hidden",
                  ),
                }),
              })
            }
          />
        ))}
        {items.map((item, index) => (
          <ThreadRowItemRow
            key={item.id}
            item={item}
            placement={resolveThreadRowPlacement(placements, item)}
            dimmed={!detailsLine && resolveThreadRowPlacement(placements, item) === "details"}
            first={index === 0}
            last={index === items.length - 1}
            disabled={!ready}
            onPlace={(placement) =>
              save({ threadRowItems: setThreadRowPlacement(placements, item, placement) })
            }
            onMove={(steps) =>
              save({ threadRowItemOrder: moveThreadRowItem(order, item.id, steps) })
            }
          />
        ))}
      </SettingsSection>
    </>
  );
}

function ThreadRowItemRow(props: {
  readonly item: ThreadRowItem;
  readonly placement: (typeof THREAD_ROW_PLACEMENTS)[number]["id"];
  readonly dimmed: boolean;
  readonly first: boolean;
  readonly last: boolean;
  readonly disabled: boolean;
  readonly onPlace: (placement: (typeof THREAD_ROW_PLACEMENTS)[number]["id"]) => void;
  readonly onMove: (steps: number) => void;
}) {
  const placementLabel =
    THREAD_ROW_PLACEMENTS.find((placement) => placement.id === props.placement)?.label ?? "";
  return (
    <Menu
      title={props.item.label}
      actions={[
        ...THREAD_ROW_PLACEMENTS.map((placement) => ({
          id: placement.id,
          title: placement.label,
          state: placement.id === props.placement ? ("on" as const) : ("off" as const),
        })),
        ...(props.first ? [] : [{ id: "up", title: "Move up", image: "arrow.up" }]),
        ...(props.last ? [] : [{ id: "down", title: "Move down", image: "arrow.down" }]),
      ]}
      onPressAction={({ nativeEvent: { event } }) => {
        if (event === "up") props.onMove(-1);
        else if (event === "down") props.onMove(1);
        else {
          const placement = THREAD_ROW_PLACEMENTS.find((candidate) => candidate.id === event);
          if (placement) props.onPlace(placement.id);
        }
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${props.item.label}, ${placementLabel}`}
        accessibilityHint="Choose its line or move it"
        disabled={props.disabled}
        className={cn(
          "bg-grouped-card active:opacity-70",
          !props.first && "border-t border-border-subtle",
        )}
      >
        <ListRowLayout
          label={props.item.label}
          disabled={props.disabled}
          accessory={
            <View className="flex-row items-center gap-1.5">
              <Text
                className={cn(
                  "text-sm",
                  props.dimmed || props.placement === "hidden"
                    ? "text-foreground-muted"
                    : "text-foreground",
                )}
              >
                {placementLabel}
              </Text>
              <SymbolView name="chevron.down" size={12} tintColorClassName="accent-icon-muted" />
            </View>
          }
        />
      </Pressable>
    </Menu>
  );
}
