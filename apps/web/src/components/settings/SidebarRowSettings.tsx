import {
  DndContext,
  type DragEndEvent,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import {
  SIDEBAR_GROUP_BY_LABEL,
  SidebarGroupBy,
} from "@weave/client-runtime/state/sidebar-grouping";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { PROJECT_FOLDER_ROW_HINT, useSidebarGrouping } from "../../hooks/useSidebarGrouping";
import {
  DENSE_PROJECT_ICONS_KEY,
  SIDEBAR_VIEWS,
  THREAD_NUMBERS_KEY,
  useSidebarView,
} from "../../hooks/useSidebarView";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import {
  FIXED_THREAD_ROW_ITEMS,
  moveThreadRowItem,
  orderedThreadRowItems,
  resolveThreadRowPlacement,
  setThreadRowPlacement,
  THREAD_ROW_PLACEMENTS as SIDEBAR_ROW_PLACEMENTS,
  type ThreadRowItem as SidebarRowItem,
  type ThreadRowPlacement as SidebarRowPlacement,
} from "@weave/client-runtime/state/sidebar-row-items";
import {
  isDefaultSidebarRowLayout,
  RESET_SIDEBAR_ROW_LAYOUT,
  sidebarRowDetailsLineEnabled,
} from "../sidebar/sidebarRowItems";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

const PLACEMENT_LABELS = Object.fromEntries(
  SIDEBAR_ROW_PLACEMENTS.map((placement) => [placement.id, placement.label]),
) as Record<SidebarRowPlacement, string>;

const isSidebarGroupBy = Schema.is(SidebarGroupBy);

function isPlacement(value: unknown): value is SidebarRowPlacement {
  return SIDEBAR_ROW_PLACEMENTS.some((placement) => placement.id === value);
}

/** The details line, title wrapping, and where each thread row item shows. */
export function SidebarRowSettings() {
  const settings = useClientSettings();
  const [groupBy, setGroupBy] = useSidebarGrouping();
  const { view, setView } = useSidebarView();
  const custom = view === "custom";
  const [threadNumbers, setThreadNumbers] = useLocalStorage(
    THREAD_NUMBERS_KEY,
    false,
    Schema.Boolean,
  );
  const [projectIcons, setProjectIcons] = useLocalStorage(
    DENSE_PROJECT_ICONS_KEY,
    true,
    Schema.Boolean,
  );
  const detailsLine = sidebarRowDetailsLineEnabled(settings);
  const items = orderedThreadRowItems(settings.sidebarRowItemOrder);
  const ids = items.map((item) => item.id);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const move = (item: SidebarRowItem, steps: number) =>
    updateClientSettings({
      sidebarRowItemOrder: moveThreadRowItem(settings.sidebarRowItemOrder, item.id, steps),
    });
  const handleDragEnd = (event: DragEndEvent) => {
    if (event.over === null || event.active.id === event.over.id) return;
    const from = ids.indexOf(String(event.active.id) as SidebarRowItem["id"]);
    const to = ids.indexOf(String(event.over.id) as SidebarRowItem["id"]);
    const item = items[from];
    if (item !== undefined && to !== -1) move(item, to - from);
  };

  const toggles = [
    {
      id: "sidebar-small-text",
      description: "Show thread titles in a smaller size.",
      checked: settings.sidebarThreadSmallText,
      set: (checked: boolean) => updateClientSettings({ sidebarThreadSmallText: checked }),
    },
    {
      id: "sidebar-thread-numbers",
      description: "Number the first nine threads with their jump shortcut.",
      checked: threadNumbers,
      set: setThreadNumbers,
    },
    {
      id: "sidebar-labels",
      description: "Show each thread's labels under its title.",
      checked: !settings.sidebarThreadHideLabels,
      set: (checked: boolean) => updateClientSettings({ sidebarThreadHideLabels: !checked }),
    },
    {
      id: "sidebar-project-icons",
      description: "Show each thread's project icon.",
      checked: projectIcons,
      set: setProjectIcons,
    },
  ] as const;

  return (
    <>
      <SettingsRow
        {...searchableSetting("sidebar-view")}
        description={
          custom
            ? "Custom follows the grouping and row settings below."
            : "The grouping and row settings below apply to the Custom view."
        }
        control={
          <Select
            value={view}
            onValueChange={(value) => {
              const next = SIDEBAR_VIEWS.find(({ id }) => id === value);
              if (next) setView(next.id);
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-44" aria-label="Thread list view">
              <SelectValue>{SIDEBAR_VIEWS.find(({ id }) => id === view)?.label}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {SIDEBAR_VIEWS.map(({ id, label }) => (
                <SelectItem hideIndicator key={id} value={id}>
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        {...searchableSetting("sidebar-group-by")}
        description="How the Custom view sections its threads."
        control={
          <Select
            value={groupBy}
            onValueChange={(value) => {
              if (isSidebarGroupBy(value)) setGroupBy(value);
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-44" aria-label="Group threads by">
              <SelectValue>{SIDEBAR_GROUP_BY_LABEL[groupBy]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {SidebarGroupBy.literals.map((option) => (
                <SelectItem hideIndicator key={option} value={option}>
                  {SIDEBAR_GROUP_BY_LABEL[option]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {toggles.map(({ id, description, checked, set }) => {
        const row = searchableSetting(id);
        return (
          <SettingsRow
            key={id}
            {...row}
            description={description}
            control={
              <Switch
                checked={checked}
                onCheckedChange={(next) => set(Boolean(next))}
                aria-label={row.title}
              />
            }
          />
        );
      })}
      <SettingsRow
        {...searchableSetting("sidebar-details-line")}
        description="Show a second line under each thread with the items placed on the details line below."
        control={
          <Switch
            checked={detailsLine}
            onCheckedChange={(checked) =>
              updateClientSettings({ sidebarRowDetailsLine: Boolean(checked) })
            }
            aria-label="Details line"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("sidebar-title-wrap")}
        description="Wrap long thread titles onto as many lines as they need instead of cutting them off."
        resetAction={
          settings.sidebarThreadTitleWrap ? (
            <SettingResetButton
              label="title wrapping"
              onClick={() => updateClientSettings({ sidebarThreadTitleWrap: false })}
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.sidebarThreadTitleWrap}
            onCheckedChange={(checked) =>
              updateClientSettings({ sidebarThreadTitleWrap: Boolean(checked) })
            }
            aria-label="Wrap thread titles"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("sidebar-dense-rows")}
        description={
          groupBy === "project"
            ? PROJECT_FOLDER_ROW_HINT
            : "Show thread titles and row details on a compact line."
        }
        control={
          <Switch
            disabled={groupBy === "project"}
            checked={settings.sidebarThreadDenseRows ?? false}
            onCheckedChange={(checked) =>
              updateClientSettings({ sidebarThreadDenseRows: Boolean(checked) })
            }
            aria-label="Dense rows"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("sidebar-row-items")}
        description={
          detailsLine
            ? "Choose the line each item shows on, and drag to order them. The hover card shows every item."
            : "Choose the line each item shows on, and drag to order them. Details line items show once the details line is on. The hover card shows every item."
        }
        resetAction={
          isDefaultSidebarRowLayout(settings) ? null : (
            <SettingResetButton
              label="thread row items"
              onClick={() => updateClientSettings(RESET_SIDEBAR_ROW_LAYOUT)}
            />
          )
        }
      >
        <div className="mt-3 grid gap-2 pb-2 sm:grid-cols-3">
          {FIXED_THREAD_ROW_ITEMS.map((item) => (
            <label key={item.id} className="flex items-center justify-between gap-2 text-sm">
              {item.label}
              <Switch
                aria-label={item.label}
                checked={resolveThreadRowPlacement(settings.sidebarRowItems, item) !== "hidden"}
                onCheckedChange={(checked) =>
                  updateClientSettings({
                    sidebarRowItems: setThreadRowPlacement(
                      settings.sidebarRowItems,
                      item,
                      checked ? "title" : "hidden",
                    ),
                  })
                }
              />
            </label>
          ))}
        </div>
        <div className="mt-3 pb-2">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToVerticalAxis, restrictToParentElement]}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={ids} strategy={verticalListSortingStrategy}>
              <ol
                aria-label="Thread row items, in order"
                className="divide-y divide-border/60 rounded-lg border border-border/60"
              >
                {items.map((item, index) => (
                  <SidebarRowItemRow
                    key={item.id}
                    item={item}
                    placement={resolveThreadRowPlacement(settings.sidebarRowItems, item)}
                    dimmed={
                      !detailsLine &&
                      resolveThreadRowPlacement(settings.sidebarRowItems, item) === "details"
                    }
                    position={index + 1}
                    count={items.length}
                    onMove={(steps) => move(item, steps)}
                    onPlace={(placement) =>
                      updateClientSettings({
                        sidebarRowItems: setThreadRowPlacement(
                          settings.sidebarRowItems,
                          item,
                          placement,
                        ),
                      })
                    }
                  />
                ))}
              </ol>
            </SortableContext>
          </DndContext>
        </div>
      </SettingsRow>
    </>
  );
}

function SidebarRowItemRow(props: {
  readonly item: SidebarRowItem;
  readonly placement: SidebarRowPlacement;
  readonly dimmed: boolean;
  readonly position: number;
  readonly count: number;
  readonly onMove: (steps: number) => void;
  readonly onPlace: (placement: SidebarRowPlacement) => void;
}) {
  const { item } = props;
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "flex items-center gap-2 py-1.5 ps-1.5 pe-1.5",
        isDragging && "relative z-10 rounded-lg bg-background shadow-md",
      )}
    >
      <span
        ref={setActivatorNodeRef}
        {...listeners}
        aria-hidden
        className="flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/70 hover:text-foreground active:cursor-grabbing"
      >
        <GripVerticalIcon className="size-3.5" />
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 text-sm break-words",
          props.dimmed && "text-muted-foreground",
        )}
      >
        {item.label}
      </span>
      <Select
        value={props.placement}
        onValueChange={(value) => {
          if (isPlacement(value)) props.onPlace(value);
        }}
      >
        <SelectTrigger size="sm" className="w-36 shrink-0" aria-label={`${item.label} placement`}>
          <SelectValue>{PLACEMENT_LABELS[props.placement]}</SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {SIDEBAR_ROW_PLACEMENTS.map((placement) => (
            <SelectItem hideIndicator key={placement.id} value={placement.id}>
              {placement.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <span className="flex items-center gap-0.5">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={props.position === 1}
          aria-label={`Move ${item.label} up`}
          onClick={() => props.onMove(-1)}
        >
          <ArrowUpIcon />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={props.position === props.count}
          aria-label={`Move ${item.label} down`}
          onClick={() => props.onMove(1)}
        >
          <ArrowDownIcon />
        </Button>
      </span>
    </li>
  );
}
