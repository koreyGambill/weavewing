import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { LimitAccount } from "@weave/shared/usageLimits";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  GripVerticalIcon,
  PinIcon,
  PinOffIcon,
} from "lucide-react";

import { cn } from "../../lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Toggle } from "../ui/toggle";
import {
  isPinned,
  limitAccountLabel,
  moveAccount,
  orderAccounts,
  showsProviderIcons,
  togglePin,
} from "./sidebarUsageLimits.logic";
import { useSidebarLimitAccounts, useSidebarUsagePins } from "./sidebarUsagePins";
import { UsageMeterSettings } from "./UsageMeterSettings";

/** Chooses which accounts the sidebar's limits chart shows, their order, and whether icons mark them. */
export function UsageSidebarPins() {
  const accounts = useSidebarLimitAccounts();
  const [pins, setPins] = useSidebarUsagePins();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  if (accounts.length === 0) return null;
  const ordered = orderAccounts(pins, accounts);
  const move = (key: string, toIndex: number) =>
    setPins((current) => moveAccount(current, accounts, key, toIndex));
  return (
    <section aria-label="Show in sidebar" className="flex flex-col gap-1.5 text-xs">
      <span className="text-muted-foreground">Show in sidebar</span>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis]}
        onDragEnd={({ active, over }) => {
          if (!over) return;
          move(
            String(active.id),
            ordered.findIndex((account) => account.key === over.id),
          );
        }}
      >
        <SortableContext
          items={ordered.map((account) => account.key)}
          strategy={verticalListSortingStrategy}
        >
          <ul aria-label="Sidebar meter order" className="flex flex-col gap-1">
            {ordered.map((account, index) => (
              <SortableAccount
                key={account.key}
                account={account}
                pinned={isPinned(pins, account.key)}
                onTogglePin={() => setPins((current) => togglePin(current, account.key, accounts))}
                onMoveUp={index > 0 ? () => move(account.key, index - 1) : null}
                onMoveDown={index < ordered.length - 1 ? () => move(account.key, index + 1) : null}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      <label className="flex items-center justify-between gap-2 pt-1">
        <span className="text-muted-foreground">Provider icons beside sidebar meters</span>
        <Switch
          checked={showsProviderIcons(pins)}
          onCheckedChange={(checked) =>
            setPins((current) => ({ ...current, showIcons: Boolean(checked) }))
          }
        />
      </label>
      <UsageMeterSettings />
    </section>
  );
}

function SortableAccount({
  account,
  pinned,
  onTogglePin,
  onMoveUp,
  onMoveDown,
}: {
  readonly account: LimitAccount;
  readonly pinned: boolean;
  readonly onTogglePin: () => void;
  readonly onMoveUp: (() => void) | null;
  readonly onMoveDown: (() => void) | null;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: account.key });
  const label = limitAccountLabel(account);
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-usage-account={account.key}
      className={cn(
        "flex items-center gap-1 rounded-md",
        isDragging && "relative z-10 bg-popover shadow-md",
      )}
    >
      <Button
        ref={setActivatorNodeRef}
        size="icon-xs"
        variant="ghost-muted"
        {...attributes}
        {...listeners}
        aria-label={`Drag ${label}`}
        className="shrink-0 cursor-grab touch-none active:cursor-grabbing"
      >
        <GripVerticalIcon />
      </Button>
      <Toggle
        variant="outline"
        size="xs"
        aria-label={`Show ${label} in sidebar`}
        pressed={pinned}
        onPressedChange={onTogglePin}
        className="min-w-0 flex-1 justify-start"
      >
        <ProviderInstanceIcon
          driverKind={account.driver}
          displayName={providerClients.get(account.driver)?.label ?? String(account.driver)}
          accentColor={account.accentColor}
          indicatorBackground="var(--background)"
          className="size-4"
          iconClassName="size-3.5 text-foreground/80"
        />
        <span className="min-w-0 flex-1 truncate text-start">{label}</span>
        {pinned ? (
          <PinIcon aria-hidden className="size-3.5" />
        ) : (
          <PinOffIcon aria-hidden className="size-3.5 opacity-40" />
        )}
      </Toggle>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={`Move ${label} up`}
        disabled={!onMoveUp}
        onClick={onMoveUp ?? undefined}
        className="shrink-0"
      >
        <ChevronUpIcon />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={`Move ${label} down`}
        disabled={!onMoveDown}
        onClick={onMoveDown ?? undefined}
        className="shrink-0"
      >
        <ChevronDownIcon />
      </Button>
    </li>
  );
}
