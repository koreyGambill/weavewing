import {
  DndContext,
  type DragEndEvent,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, GripVerticalIcon, XIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ThreadLabelDot } from "./threadLabelAccent";

/** The labels that head the list, in order. A thread stands under the first one it has. */
export function SidebarLabelHeadings(props: {
  /** Every label a thread has, for the choice. */
  labels: readonly string[];
  headings: readonly string[];
  onChange: (headings: readonly string[]) => void;
}) {
  const { headings, onChange } = props;
  const labels = [...new Set([...props.labels, ...headings])].sort((a, b) => a.localeCompare(b));
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const move = (label: string, to: number) =>
    onChange(arrayMove([...headings], headings.indexOf(label), to));
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (over !== null && active.id !== over.id) {
      move(String(active.id), headings.indexOf(String(over.id)));
    }
  };
  return (
    <section aria-label="Headings" className="space-y-1 pb-1">
      <div className="flex min-h-8 items-center justify-between gap-2 text-sm">
        Headings
        {labels.length > 0 ? (
          <Menu>
            <MenuTrigger
              render={
                <Button size="xs" variant={headings.length > 0 ? "secondary" : "ghost-muted"} />
              }
            >
              {headings.length > 0 ? `${headings.length} of ${labels.length}` : "All labels"}
              <ChevronDownIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {labels.map((label) => (
                <MenuCheckboxItem
                  key={label}
                  checked={headings.includes(label)}
                  onCheckedChange={(checked) =>
                    onChange(
                      checked ? [...headings, label] : headings.filter((other) => other !== label),
                    )
                  }
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <ThreadLabelDot label={label} />
                    <span className="max-w-56 truncate">{label}</span>
                  </span>
                </MenuCheckboxItem>
              ))}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
      {headings.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {labels.length > 0
            ? "Each thread stands once, under its first label from A to Z. Choose labels to set your own order."
            : "No thread has a label yet. Right-click a thread and choose Edit labels."}
        </p>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToVerticalAxis, restrictToParentElement]}
          onDragEnd={handleDragEnd}
        >
          <SortableContext items={[...headings]} strategy={verticalListSortingStrategy}>
            <ol
              aria-label="Headings, first match first"
              className="divide-y divide-border/60 rounded-md border border-border/60"
            >
              {headings.map((label, index) => (
                <HeadingRow
                  key={label}
                  label={label}
                  first={index === 0}
                  last={index === headings.length - 1}
                  onMove={(steps) => move(label, index + steps)}
                  onRemove={() => onChange(headings.filter((other) => other !== label))}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}
    </section>
  );
}

function HeadingRow(props: {
  label: string;
  first: boolean;
  last: boolean;
  onMove: (steps: number) => void;
  onRemove: () => void;
}) {
  const { label } = props;
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: label });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "flex items-center gap-1.5 pe-1 text-sm",
        isDragging && "relative z-10 rounded-md bg-popover shadow-md",
      )}
    >
      <span
        ref={setActivatorNodeRef}
        {...listeners}
        className="flex min-w-0 flex-1 cursor-grab touch-none items-center gap-1.5 py-1 ps-1.5 active:cursor-grabbing"
      >
        <GripVerticalIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
        <ThreadLabelDot label={label} />
        <span className="truncate">{label}</span>
      </span>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        disabled={props.first}
        aria-label={`Move ${label} up`}
        onClick={() => props.onMove(-1)}
      >
        <ArrowUpIcon />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        disabled={props.last}
        aria-label={`Move ${label} down`}
        onClick={() => props.onMove(1)}
      >
        <ArrowDownIcon />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={`Remove ${label} from the headings`}
        onClick={props.onRemove}
      >
        <XIcon />
      </Button>
    </li>
  );
}
