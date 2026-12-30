import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import type { ChannelEntry } from "../../state/channels";
import { useSideToolPreferences } from "../SideToolFrame";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Switch } from "../ui/switch";
import type { MutateChannel } from "./ChannelMessage";
import { useChannelPreferences } from "./channelPreferences";
import type { ChannelRow } from "./channelRows";
import { ChannelSettingsForm, SettingLine, SettingSelect } from "./ChannelSettingsForm";

const GENERAL = "general";

/** Every channel at the left and one channel's settings at the right. */
export function ChannelSettings({
  rows,
  openOn,
  canChange,
  mutate,
  create,
  close,
}: {
  rows: readonly ChannelRow[];
  /** The key of the channel to begin with, or null for what all channels share. */
  openOn: string | null;
  canChange: (entry: ChannelEntry) => boolean;
  mutate: MutateChannel;
  create: (() => void) | undefined;
  close: () => void;
}) {
  const channels = rows.flatMap((row) =>
    row.entries.filter(canChange).map((entry) => ({
      entry,
      name: row.alerts ? row.name : `# ${row.name}`,
      machine: row.entries.length > 1 ? entry.machineLabel : row.machine,
    })),
  );
  const [selected, setSelected] = useState(openOn ?? GENERAL);
  // Forms stay behind the shown one, so looking at another channel loses no edit.
  const [visited, setVisited] = useState<readonly string[]>([selected]);
  const current = channels.some(({ entry }) => entry.key === selected) ? selected : GENERAL;
  const show = (key: string) => {
    setSelected(key);
    if (!visited.includes(key)) setVisited([...visited, key]);
  };
  const items = [
    { key: GENERAL, name: "All channels", machine: null },
    ...channels.map(({ entry, name, machine }) => ({ key: entry.key, name, machine })),
  ];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="h-160 max-w-3xl">
        <DialogTitle className="sr-only">Channel settings</DialogTitle>
        <div className="flex min-h-0 flex-1 max-sm:flex-col">
          <nav
            aria-label="Channels to set"
            className="flex min-h-0 w-52 shrink-0 flex-col gap-px overflow-y-auto border-e p-2 max-sm:hidden"
          >
            {items.map(({ key, name, machine }) => (
              <button
                key={key}
                type="button"
                aria-pressed={key === current}
                className={cn(
                  "w-full min-w-0 cursor-pointer rounded-md px-2 py-1 text-start text-sm leading-snug text-muted-foreground outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-accent aria-pressed:text-foreground",
                  key === GENERAL && "mb-1.5",
                )}
                onClick={() => show(key)}
              >
                <span className="line-clamp-3 wrap-anywhere">
                  {name}
                  {machine ? ` · ${machine}` : ""}
                </span>
              </button>
            ))}
            {create ? (
              <div className="pt-1.5">
                <Button size="sm" variant="ghost" onClick={create}>
                  <PlusIcon aria-hidden />
                  New channel
                </Button>
              </div>
            ) : null}
          </nav>
          <div className="border-b p-3 pe-12 sm:hidden">
            <SettingSelect
              label="Channel"
              value={current}
              items={items.map(({ key, name, machine }) => ({
                value: key,
                label: machine ? `${name} · ${machine}` : name,
              }))}
              onChange={show}
            />
          </div>
          {current === GENERAL ? <GeneralSettings /> : null}
          {channels
            .filter(({ entry }) => visited.includes(entry.key))
            .map(({ entry }) => (
              <div
                key={entry.key}
                className={cn("min-h-0 min-w-0 flex-1", entry.key === current ? "flex" : "hidden")}
              >
                <ChannelSettingsForm
                  entry={entry}
                  mutate={(input) => mutate(entry.environmentId, input)}
                />
              </div>
            ))}
        </div>
      </DialogPopup>
    </Dialog>
  );
}

/** What all channels share, kept on this device. */
function GeneralSettings() {
  const { opensWith, readsBy } = useChannelPreferences();
  const utc = useSideToolPreferences((state) => state.utc);
  const setUtc = useSideToolPreferences((state) => state.setUtc);
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 pb-4 text-sm">
      <h2 className="pe-8 pt-4 pb-3 text-base font-semibold">All channels</h2>
      <SettingLine label="Open with" help="What you see first.">
        <SettingSelect
          label="Open with"
          value={opensWith}
          items={[
            { value: "all", label: "All" },
            { value: "last", label: "Last channel" },
          ]}
          onChange={(value) => useChannelPreferences.setState({ opensWith: value })}
        />
      </SettingLine>
      <SettingLine label="Mark as read" help="When a message counts as read.">
        <SettingSelect
          label="Mark as read"
          value={readsBy}
          items={[
            { value: "seeing", label: "When I’ve seen it" },
            { value: "hand", label: "Only by hand" },
          ]}
          onChange={(value) => useChannelPreferences.setState({ readsBy: value })}
        />
      </SettingLine>
      <SettingLine label="Show exact times in UTC">
        <Switch aria-label="Show exact times in UTC" checked={utc} onCheckedChange={setUtc} />
      </SettingLine>
      <p className="border-t pt-3 text-xs text-muted-foreground">
        These settings count on this device.
      </p>
    </div>
  );
}
