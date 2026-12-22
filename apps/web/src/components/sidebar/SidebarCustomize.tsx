import {
  FIXED_THREAD_ROW_ITEMS,
  resolveThreadRowPlacement,
  setThreadRowPlacement,
  THREAD_ROW_ITEMS,
} from "@weave/client-runtime/state/sidebar-row-items";
import {
  SIDEBAR_GROUP_BY_LABEL,
  SidebarGroupBy,
} from "@weave/client-runtime/state/sidebar-grouping";
import type { SidebarView } from "@weave/contracts/settings";
import * as Schema from "effect/Schema";
import { RotateCcwIcon, XIcon } from "lucide-react";
import type { ReactNode, RefObject } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  DEFAULT_QUIET_ROW_OPTIONS,
  type QuietRowOptions,
  useQuietRowOptions,
} from "../../hooks/useQuietRowOptions";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { useSidebarGrouping } from "../../hooks/useSidebarGrouping";
import {
  DENSE_PROJECT_ICONS_KEY,
  SIDEBAR_VIEWS,
  THREAD_NUMBERS_KEY,
} from "../../hooks/useSidebarView";
import { Button } from "../ui/button";
import { Popover, PopoverPopup } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { RESET_SIDEBAR_ROW_LAYOUT, sidebarRowDetailsLineEnabled } from "./sidebarRowItems";

interface Choice {
  readonly id: string;
  readonly label: string;
}

const isSidebarGroupBy = Schema.is(SidebarGroupBy);

const ROW_OPTIONS: ReadonlyArray<{ readonly id: keyof QuietRowOptions; readonly label: string }> = [
  { id: "need", label: "What it needs from you" },
  { id: "time", label: "Time" },
  { id: "project", label: "Project on every row" },
  { id: "provider", label: "Provider" },
  { id: "numbers", label: "Shortcut numbers" },
];
const TITLE_OPTIONS: typeof ROW_OPTIONS = [
  { id: "wrapTitles", label: "Wrap long titles" },
  { id: "smallTitles", label: "Smaller titles" },
];
const ARC_OPTIONS: typeof ROW_OPTIONS = [
  { id: "summary", label: "How the work is going" },
  { id: "symbols", label: "Symbols when closed" },
];

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-t border-border/60 px-3 py-2">
      <h3 className="pb-1 text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function Toggle(props: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex min-h-7 cursor-pointer items-center justify-between gap-3 text-sm">
      {props.label}
      <Switch
        aria-label={props.label}
        checked={props.checked}
        onCheckedChange={(checked) => props.onChange(Boolean(checked))}
      />
    </label>
  );
}

function Pick(props: {
  label: string;
  value: string;
  options: readonly Choice[];
  onChange: (id: string) => void;
}) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-3 text-sm">
      {props.label}
      <Select
        value={props.value}
        onValueChange={(value) => {
          if (typeof value === "string") props.onChange(value);
        }}
      >
        <SelectTrigger size="sm" className="w-40" aria-label={props.label}>
          <SelectValue>{props.options.find(({ id }) => id === props.value)?.label}</SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {props.options.map(({ id, label }) => (
            <SelectItem hideIndicator key={id} value={id}>
              {label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

function DesignedOptions({ arcs }: { arcs: boolean }) {
  const [options, setOptions] = useQuietRowOptions();
  const toggles = (list: typeof ROW_OPTIONS) =>
    list.map(({ id, label }) => (
      <Toggle
        key={id}
        label={label}
        checked={options[id]}
        onChange={(checked) => setOptions((current) => ({ ...current, [id]: checked }))}
      />
    ));
  return (
    <>
      {arcs ? <Group title="Arcs">{toggles(ARC_OPTIONS)}</Group> : null}
      <Group title="Threads">{toggles(ROW_OPTIONS)}</Group>
      <Group title="Titles">{toggles(TITLE_OPTIONS)}</Group>
    </>
  );
}

function CustomOptions() {
  const settings = useClientSettings();
  const [groupBy, setGroupBy] = useSidebarGrouping();
  const [numbers, setNumbers] = useLocalStorage(THREAD_NUMBERS_KEY, false, Schema.Boolean);
  const [icons, setIcons] = useLocalStorage(DENSE_PROJECT_ICONS_KEY, true, Schema.Boolean);
  const detailsLine = sidebarRowDetailsLineEnabled(settings);
  return (
    <>
      <Group title="Layout">
        <Pick
          label="Group by"
          value={groupBy}
          options={SidebarGroupBy.literals.map((id) => ({ id, label: SIDEBAR_GROUP_BY_LABEL[id] }))}
          onChange={(value) => {
            if (isSidebarGroupBy(value)) setGroupBy(value);
          }}
        />
        <Toggle
          label="Dense rows"
          checked={settings.sidebarThreadDenseRows ?? false}
          onChange={(checked) => updateClientSettings({ sidebarThreadDenseRows: checked })}
        />
        <Toggle
          label="Wrap long titles"
          checked={settings.sidebarThreadTitleWrap}
          onChange={(checked) => updateClientSettings({ sidebarThreadTitleWrap: checked })}
        />
        <Toggle
          label="Smaller titles"
          checked={settings.sidebarThreadSmallText}
          onChange={(checked) => updateClientSettings({ sidebarThreadSmallText: checked })}
        />
      </Group>
      <Group title="Threads">
        <Toggle label="Shortcut numbers" checked={numbers} onChange={setNumbers} />
        <Toggle label="Project icons" checked={icons} onChange={setIcons} />
        <Toggle
          label="Labels"
          checked={!settings.sidebarThreadHideLabels}
          onChange={(checked) => updateClientSettings({ sidebarThreadHideLabels: !checked })}
        />
        {[...FIXED_THREAD_ROW_ITEMS, ...THREAD_ROW_ITEMS].map((item) => {
          const placement = resolveThreadRowPlacement(settings.sidebarRowItems, item);
          return (
            <Toggle
              key={item.id}
              label={item.label}
              checked={placement === "title" || (placement === "details" && detailsLine)}
              onChange={(checked) => {
                const shown = placement === "hidden" ? item.defaultPlacement : placement;
                updateClientSettings({
                  sidebarRowItems: setThreadRowPlacement(
                    settings.sidebarRowItems,
                    item,
                    checked ? shown : "hidden",
                  ),
                  ...(checked && shown === "details" && !detailsLine
                    ? { sidebarRowDetailsLine: true }
                    : {}),
                });
              }}
            />
          );
        })}
      </Group>
    </>
  );
}

/**
 * The thread list's options beside the list they change. It stays open while the list is used, so
 * each change can be judged on the real threads.
 */
export function SidebarCustomize(props: {
  open: boolean;
  onClose: () => void;
  anchor: RefObject<HTMLElement | null>;
  view: SidebarView;
  onView: (view: SidebarView) => void;
  order: string;
  /** Empty where the view decides the order. */
  orders: readonly Choice[];
  onOrder: (id: string) => void;
}) {
  const [, setOptions] = useQuietRowOptions();
  const [, setNumbers] = useLocalStorage(THREAD_NUMBERS_KEY, false, Schema.Boolean);
  const [, setIcons] = useLocalStorage(DENSE_PROJECT_ICONS_KEY, true, Schema.Boolean);
  const custom = props.view === "custom";
  const reset = () => {
    if (!custom) {
      setOptions(DEFAULT_QUIET_ROW_OPTIONS);
      return;
    }
    setNumbers(false);
    setIcons(true);
    updateClientSettings({
      ...RESET_SIDEBAR_ROW_LAYOUT,
      sidebarThreadDenseRows: false,
      sidebarThreadTitleWrap: false,
      sidebarThreadSmallText: false,
      sidebarThreadHideLabels: false,
    });
  };
  return (
    <Popover
      open={props.open}
      onOpenChange={(open, details) => {
        if (!open && details.reason === "escape-key") props.onClose();
      }}
    >
      <PopoverPopup
        anchor={props.anchor}
        side="right"
        align="start"
        sideOffset={12}
        width="sm"
        padding="none"
        aria-label="Customize the thread list"
      >
        <div className="flex items-center gap-1 py-1.5 ps-3 pe-1.5">
          <h2 className="flex-1 text-sm font-medium">Customize</h2>
          <Button size="xs" variant="ghost-muted" onClick={reset}>
            <RotateCcwIcon />
            Reset
          </Button>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Close customize"
            onClick={props.onClose}
          >
            <XIcon />
          </Button>
        </div>
        <div className="border-t border-border/60 px-3 py-2">
          <Pick
            label="View"
            value={props.view}
            options={SIDEBAR_VIEWS}
            onChange={(value) => {
              const next = SIDEBAR_VIEWS.find(({ id }) => id === value);
              if (next) props.onView(next.id);
            }}
          />
          {props.orders.length > 0 ? (
            <Pick
              label="Order"
              value={props.order}
              options={props.orders}
              onChange={props.onOrder}
            />
          ) : null}
        </div>
        {custom ? <CustomOptions /> : <DesignedOptions arcs={props.view !== "recent"} />}
      </PopoverPopup>
    </Popover>
  );
}
