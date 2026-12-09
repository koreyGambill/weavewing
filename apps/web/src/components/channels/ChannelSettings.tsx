import type { Channel, ChannelDispatchInput } from "@weave/contracts";
import { useState } from "react";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";

/** Confirms permanent deletion of a channel or post. */
export function ConfirmDelete({
  title,
  close,
  remove,
}: {
  title: string;
  close: () => void;
  remove: () => Promise<boolean>;
}) {
  const [pending, setPending] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex gap-2">
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={pending}
              onClick={async () => {
                setPending(true);
                if (await remove()) close();
                else setPending(false);
              }}
            >
              Delete
            </Button>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/** Edits the metadata and attention settings of a channel. */
export function ChannelSettings({
  channel,
  mutate,
  close,
}: {
  channel: Channel;
  mutate: (input: ChannelDispatchInput) => Promise<boolean>;
  close: () => void;
}) {
  const [name, setName] = useState(channel.name);
  const [settings, setSettings] = useState(channel.settings);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  if (deleting)
    return (
      <ConfirmDelete
        title="Delete channel?"
        close={() => setDeleting(false)}
        remove={async () => {
          const removed = await mutate({ type: "channel.delete", channelId: channel.id });
          if (removed) close();
          return removed;
        }}
      />
    );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Channel settings</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            className="grid gap-3"
            onSubmit={async (event) => {
              event.preventDefault();
              setSaving(true);
              if (
                channel.kind === "feed" &&
                name.trim() !== channel.name &&
                !(await mutate({
                  type: "channel.rename",
                  channelId: channel.id,
                  name: name.trim(),
                }))
              ) {
                setSaving(false);
                return;
              }
              if (await mutate({ type: "channel.set-settings", channelId: channel.id, settings }))
                close();
              else setSaving(false);
            }}
          >
            <label>
              Name
              <Input
                required
                maxLength={128}
                value={name}
                disabled={channel.kind === "alerts" || saving}
                onChange={(event) => setName(event.currentTarget.value)}
              />
            </label>
            {(
              [
                ["mustAcknowledge", "Must acknowledge"],
                ["raiseBell", "Raise the bell"],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={settings[key]}
                  disabled={saving || (key === "mustAcknowledge" && channel.kind === "alerts")}
                  onChange={(event) =>
                    setSettings({ ...settings, [key]: event.currentTarget.checked })
                  }
                />
                {label}
              </label>
            ))}
            <label className="flex items-center justify-between gap-2">
              Unread dot
              <select
                aria-label="Unread dot"
                value={settings.unreadDot}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  if (value === "bell-and-list" || value === "list-only" || value === "muted")
                    setSettings({ ...settings, unreadDot: value });
                }}
              >
                <option value="bell-and-list">Bell and list</option>
                <option value="list-only">List only</option>
                <option value="muted">Muted</option>
              </select>
            </label>
            <label className="flex items-center justify-between gap-2">
              Notify
              <select
                aria-label="Notify"
                value={settings.notify}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  if (
                    value === "never" ||
                    value === "every-post" ||
                    value === "failures-and-warnings"
                  )
                    setSettings({ ...settings, notify: value });
                }}
              >
                <option value="never">Never</option>
                <option value="every-post">Every post</option>
                <option value="failures-and-warnings">Failures and warnings</option>
              </select>
            </label>
            <label>
              Keep history (days)
              <Input
                type="number"
                min={1}
                max={3650}
                required
                value={settings.historyDays}
                onChange={(event) =>
                  setSettings({ ...settings, historyDays: Number(event.currentTarget.value) })
                }
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={saving || !name.trim()}>
                Save settings
              </Button>
              {channel.kind === "feed" ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving}
                  onClick={() => setDeleting(true)}
                >
                  Delete channel
                </Button>
              ) : null}
            </div>
          </form>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
