import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import type { ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import {
  findAppBarMenuItem,
  menuActionsFromAppBarItems,
} from "../../components/ui/menuActionItems";
import { waitingCardsEnvironmentIdsAtom } from "../../state/waiting-scopes";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { summarizeThreadFilter } from "./threadFilters.logic";
import { useFilterCountAnnouncement } from "./useFilterCountAnnouncement";
import { THREAD_FILTER_KIND, type ThreadListFilterState } from "./useThreadListFilters";

/**
 * The list's filters above it: a chip for each that is on, which a tap removes, and below them how
 * much is left out. Without `menu`, the header has the button to choose filters.
 */
export function ThreadListFilters(props: {
  readonly filters: ThreadListFilterState;
  readonly menu: boolean;
  readonly threads: readonly EnvironmentThreadShell[];
  /** Whether the list keeps a thread among its pinned and active ones. */
  readonly isOpen: (thread: EnvironmentThreadShell) => boolean;
  readonly onOpenThread: (thread: EnvironmentThreadShell) => void;
  /** Whether this list is the one on screen, and so may speak. */
  readonly visible: boolean;
  /** List padding the scroller bleeds through so pills start where row content does. */
  readonly gutter: number;
  readonly children?: ReactNode;
}) {
  const { active, menu } = props.filters;
  const { themeAppearance } = useAppearancePreferences();
  const waitingCardsEnvironmentIds = useAtomValue(waitingCardsEnvironmentIdsAtom);
  const summarize = () =>
    summarizeThreadFilter({
      threads: props.threads,
      isShown: props.filters.isShown,
      isOpen: props.isOpen,
      waitingCardsEnvironmentIds,
    });
  // Counted only while something is filtered, or once to say that nothing is any more.
  const summary = active.length > 0 ? summarize() : null;
  const count = (of: ReturnType<typeof summarize>) =>
    active.length > 0 ? `${of.shown} of ${of.total} threads` : `${of.total} threads`;
  useFilterCountAnnouncement({
    changes: props.filters.changes,
    text: () => count(summary ?? summarize()),
    enabled: props.visible,
  });
  if (active.length === 0 && !props.menu && !props.children) return null;
  return (
    <View style={{ marginHorizontal: -props.gutter }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ overflow: "visible" }}
        contentContainerStyle={{
          alignItems: "center",
          paddingHorizontal: 20,
          paddingTop: 2,
          paddingBottom: 10,
          gap: 8,
        }}
      >
        {props.children}
        {props.menu && menu.length > 0 ? (
          <ListFilterMenu
            label="Filter"
            accessibilityLabel="Filter threads"
            icon="line.3.horizontal.decrease"
            iconOnly={active.length > 0}
            actions={menuActionsFromAppBarItems(menu)}
            onSelect={(id) => findAppBarMenuItem(menu, id)?.onPress()}
          />
        ) : null}
        {active.map((filter) => {
          const { icon, label } = THREAD_FILTER_KIND[filter.kind];
          return (
            <Chip
              key={`${filter.kind}:${filter.id}`}
              label={filter.name}
              icon={icon}
              trailingIcon="xmark"
              selected
              glass
              colorScheme={themeAppearance}
              removes
              accessibilityLabel={`Remove filter ${filter.name}`}
              accessibilityHint={label}
              onPress={() => props.filters.toggle(filter)}
            />
          );
        })}
      </ScrollView>
      {summary ? (
        <FilterSummary
          count={count(summary)}
          hiddenNeedingUser={summary.hiddenNeedingUser}
          onClear={props.filters.clear}
          onOpenThread={props.onOpenThread}
        />
      ) : null}
    </View>
  );
}

function FilterSummary(props: {
  readonly count: string;
  readonly hiddenNeedingUser: readonly EnvironmentThreadShell[];
  readonly onClear: () => void;
  readonly onOpenThread: (thread: EnvironmentThreadShell) => void;
}) {
  const { hiddenNeedingUser } = props;
  const [first] = hiddenNeedingUser;
  const count = hiddenNeedingUser.length;
  return (
    <View className="flex-row flex-wrap items-center gap-x-4 px-5 pb-1">
      <Text className="py-1.5 text-xs text-foreground-muted" accessibilityLiveRegion="polite">
        {props.count}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Remove all filters"
        hitSlop={10}
        onPress={props.onClear}
        className="py-1.5 active:opacity-60"
      >
        <Text className="text-xs font-weave-medium text-primary-text">Clear</Text>
      </Pressable>
      {first ? (
        <Pressable
          accessibilityRole="button"
          accessibilityHint={count === 1 ? "Opens it" : "Opens the first of them"}
          hitSlop={10}
          onPress={() => props.onOpenThread(first)}
          className="py-1.5 active:opacity-60"
        >
          <Text className="text-xs font-weave-medium text-warning-foreground">
            {count} hidden {count === 1 ? "thread needs" : "threads need"} you
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
