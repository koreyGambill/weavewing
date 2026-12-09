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
import { PROJECT_FOLDER_ROW_HINT, useSidebarGrouping } from "../../hooks/useSidebarGrouping";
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

function isPlacement(value: unknown): value is SidebarRowPlacement {
  return SIDEBAR_ROW_PLACEMENTS.some((placement) => placement.id === value);
}

/** The details line, title wrapping, and where each thread row item shows. */
export function SidebarRowSettings() {
  const settings = useClientSettings();
  const [groupBy] = useSidebarGrouping();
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

  return (
    <>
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
