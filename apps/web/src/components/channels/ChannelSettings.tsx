import { savedUnreadDot } from "@weave/shared/channelMute";
import { useMutedText } from "./ChannelMute";
import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { MAX_CHANNEL_BODY_BYTES } from "@weave/contracts";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import { Textarea } from "../ui/textarea";
import type { Channel, ChannelBanner, ChannelDispatchInput, EnvironmentId } from "@weave/contracts";
import { ChannelSubscriptions } from "./ChannelSubscriptions";
import { useChannelListener } from "./useChannelListener";
import { useId, useState } from "react";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";

/** Confirms permanent deletion of a channel or post. */
export function ConfirmDelete({
  title,
  name,
  close,
  remove,
}: {
  title: string;
  name: string;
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
          <DialogDescription className="wrap-anywhere">
            “{name}” will be deleted permanently.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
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
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

const unreadDots = [
  { value: "bell-and-list", label: "Bell and list" },
  { value: "list-only", label: "List only" },
  { value: "muted", label: "Muted" },
] as const;
const notifications = [
  { value: "never", label: "Never" },
  { value: "every-post", label: "Every post" },
  { value: "failures-and-warnings", label: "Failures and warnings" },
] as const;
const channelBodyEncoder = new TextEncoder();

const MAX_GUIDANCE_LENGTH = 280;
const guidanceLineBreak = /[\r\n\u2028\u2029]/;
const guidanceControlCharacter = /[\p{Cc}\p{Cf}]/u;
const MIN_POSTS_PER_HOUR = 1;
const MAX_POSTS_PER_HOUR = 600;

function invalidGuidance(value: string): string | null {
  if (guidanceLineBreak.test(value)) return "Keep guidance on one line.";
  if (guidanceControlCharacter.test(value)) return "Remove control characters from the guidance.";
  if (value.length > MAX_GUIDANCE_LENGTH) return "Use at most 280 characters.";
  return null;
}

const BANNER_CHOICES = {
  size: [
    { value: "off", label: "Off" },
    { value: "compact", label: "Compact" },
    { value: "large", label: "Large" },
  ],
  color: [
    { value: "red", label: "Red" },
    { value: "neutral", label: "Neutral, amber when you're needed" },
  ],
  priority: [
    { value: "high", label: "Before other feeds" },
    { value: "normal", label: "Normal" },
  ],
} as const;
const BANNER_LABELS = { size: "Banner", color: "Banner color", priority: "Banner priority" };

/** How this feed's open incidents show across the app; color and priority need a banner. */
function BannerSettings({
  banner,
  disabled,
  onChange,
}: {
  banner: ChannelBanner;
  disabled: boolean;
  onChange: (banner: ChannelBanner) => void;
}) {
  const fields =
    banner.size === "off" ? (["size"] as const) : (["size", "color", "priority"] as const);
  return fields.map((field) => (
    <div key={field} className="flex items-center justify-between gap-2">
      <span className="shrink-0">{BANNER_LABELS[field]}</span>
      <Select
        items={BANNER_CHOICES[field]}
        value={banner[field]}
        disabled={disabled}
        onValueChange={(value) => {
          if (value) onChange({ ...banner, [field]: value });
        }}
      >
        <SelectTrigger aria-label={BANNER_LABELS[field]}>
          <SelectValue />
        </SelectTrigger>
        <SelectPopup>
          {BANNER_CHOICES[field].map(({ value, label }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  ));
}

/** Edits the metadata and attention settings of a channel. */
export function ChannelSettings({
  environmentId,
  channel,
  mutate,
  close,
}: {
  environmentId: EnvironmentId;
  channel: Channel;
  mutate: (input: ChannelDispatchInput) => Promise<boolean>;
  close: () => void;
}) {
  const [name, setName] = useState(channel.name);
  const [historyDays, setHistoryDays] = useState(String(channel.settings.historyDays));
  const [opened] = useState(channel.settings);
  const [settings, setSettings] = useState(opened);
  const mutedText = useMutedText(channel);
  const defaultPostsPerHour = channel.kind === "alerts" ? 20 : 100;
  const configuredPostsPerHour = channel.settings.postsPerHour;
  const [postsPerHour, setPostsPerHour] = useState(
    String(configuredPostsPerHour ?? defaultPostsPerHour),
  );
  const postsPerHourHelpId = useId();
  const guidanceHelpId = useId();
  const [guidanceError, setGuidanceError] = useState<string | null>(null);
  const guidance = settings.guidance ?? "";
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const listener = useChannelListener(environmentId, channel);
  if (deleting)
    return (
      <ConfirmDelete
        title="Delete channel?"
        name={channel.name}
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
              const error = invalidGuidance(guidance);
              if (error || saving) {
                setGuidanceError(error);
                return;
              }
              const limit = Number(postsPerHour);
              if (
                !Number.isInteger(limit) ||
                limit < MIN_POSTS_PER_HOUR ||
                limit > MAX_POSTS_PER_HOUR
              )
                return;
              if (!listener.ready()) return;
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
              const { guidance: draft, ...attention } = settings;
              const trimmed = draft?.trim();
              const next = {
                ...attention,
                unreadDot: savedUnreadDot(
                  opened.unreadDot,
                  settings.unreadDot,
                  channel.settings.unreadDot,
                ),
                historyDays: Number(historyDays),
                mustAcknowledge: channel.kind === "alerts" || settings.mustAcknowledge,
                ...(trimmed ? { guidance: trimmed } : {}),
                ...(configuredPostsPerHour !== undefined || limit !== defaultPostsPerHour
                  ? { postsPerHour: limit }
                  : {}),
              };
              if (
                (await mutate({
                  type: "channel.set-settings",
                  channelId: channel.id,
                  settings: next,
                  keepUnreadDot: settings.unreadDot === opened.unreadDot,
                })) &&
                (await listener.save())
              )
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
            {listener.field(saving)}
            <div className="grid gap-1">
              <label htmlFor={`${guidanceHelpId}-input`}>Guidance for agents</label>
              <Input
                id={`${guidanceHelpId}-input`}
                aria-describedby={guidanceHelpId}
                aria-invalid={guidanceError !== null}
                maxLength={MAX_GUIDANCE_LENGTH}
                value={guidance}
                disabled={saving}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setSettings({ ...settings, guidance: value });
                  setGuidanceError(invalidGuidance(value));
                }}
                onPaste={(event) => {
                  const input = event.currentTarget;
                  const pasted = event.clipboardData.getData("text/plain");
                  const start = input.selectionStart ?? guidance.length;
                  const end = input.selectionEnd ?? start;
                  const error = invalidGuidance(
                    guidance.slice(0, start) + pasted + guidance.slice(end),
                  );
                  if (error) {
                    event.preventDefault();
                    setGuidanceError(error);
                  }
                }}
              />
              <div
                id={guidanceHelpId}
                className="flex items-start gap-2 text-xs text-muted-foreground"
              >
                <p className="min-w-0 flex-1">
                  Added to every agent’s instructions. Say when to post in this channel.
                </p>
                <span className="shrink-0 tabular-nums">
                  {guidance.length}/{MAX_GUIDANCE_LENGTH}
                </span>
              </div>
              {guidanceError ? (
                <p role="alert" className="text-xs text-destructive-foreground">
                  {guidanceError}
                </p>
              ) : null}
            </div>
            {(
              [
                ["mustAcknowledge", "Must acknowledge"],
                ["raiseBell", "Raise the bell"],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2">
                <Checkbox
                  checked={
                    key === "mustAcknowledge" && channel.kind === "alerts" ? true : settings[key]
                  }
                  disabled={saving || (key === "mustAcknowledge" && channel.kind === "alerts")}
                  onCheckedChange={(checked) => setSettings({ ...settings, [key]: checked })}
                />
                {label}
              </label>
            ))}
            <div className="flex items-center justify-between gap-2">
              <span className="shrink-0">Unread dot</span>
              <Select
                items={unreadDots}
                value={settings.unreadDot}
                disabled={saving}
                onValueChange={(value) => {
                  if (value) setSettings({ ...settings, unreadDot: value });
                }}
              >
                <SelectTrigger aria-label="Unread dot">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {unreadDots.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            {settings.unreadDot === "muted" && mutedText !== null ? (
              <p className="-mt-2 text-xs text-muted-foreground">{mutedText}</p>
            ) : null}
            {settings.banner ? (
              <BannerSettings
                banner={settings.banner}
                disabled={saving}
                onChange={(banner) => setSettings({ ...settings, banner })}
              />
            ) : null}
            <div className="flex items-center justify-between gap-2">
              <span className="shrink-0">Notify</span>
              <Select
                items={notifications}
                value={settings.notify}
                disabled={saving}
                onValueChange={(value) => {
                  if (value) setSettings({ ...settings, notify: value });
                }}
              >
                <SelectTrigger aria-label="Notify">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {notifications.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <label>
              Keep history (days)
              <Input
                type="number"
                min={1}
                max={3650}
                step={1}
                required
                disabled={saving}
                value={historyDays}
                onChange={(event) => setHistoryDays(event.currentTarget.value)}
              />
            </label>
            <div className="grid gap-1">
              <label htmlFor={`${postsPerHourHelpId}-input`}>Posts per hour</label>
              <Input
                id={`${postsPerHourHelpId}-input`}
                aria-describedby={postsPerHourHelpId}
                type="number"
                min={MIN_POSTS_PER_HOUR}
                max={MAX_POSTS_PER_HOUR}
                step={1}
                required
                disabled={saving}
                value={postsPerHour}
                onChange={(event) => setPostsPerHour(event.currentTarget.value)}
              />
              <p id={postsPerHourHelpId} className="text-xs text-muted-foreground">
                All senders together can publish this many posts to this channel in an hour. The
                default is {defaultPostsPerHour}.
              </p>
            </div>
            {channel.kind === "feed" ? (
              <ChannelSubscriptions
                environmentId={environmentId}
                value={settings.subscriptions ?? []}
                disabled={saving}
                onChange={(subscriptions) => setSettings({ ...settings, subscriptions })}
              />
            ) : null}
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

/** Creates an empty channel or publishes a post and displays the server's validation errors. */
export function ChannelWriteDialog(
  props: { alerts: boolean; close: () => void } & (
    | {
        mode: "create";
        machines: readonly { environmentId: EnvironmentId; label: string }[];
        preferredMachine?: EnvironmentId | undefined;
        submit: (
          name: string,
          environmentId: EnvironmentId,
        ) => Promise<AtomCommandResult<unknown, unknown>>;
      }
    | {
        mode: "post";
        submit: (
          title: string,
          body: string,
          importance?: "urgent" | "important",
        ) => Promise<AtomCommandResult<unknown, unknown>>;
      }
  ),
) {
  const { mode, alerts, close } = props;
  const machineLabel = useId();
  const [machine, setMachine] = useState(() =>
    props.mode === "create" ? props.preferredMachine : undefined,
  );
  const machines = props.mode === "create" ? props.machines : [];
  const environmentId =
    machines.length === 1
      ? machines[0]?.environmentId
      : machines.find((item) => item.environmentId === machine)?.environmentId;
  const creating = mode === "create";
  const heading = creating ? "New channel" : "New post";
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const bodyTooLong = channelBodyEncoder.encode(body).byteLength > MAX_CHANNEL_BODY_BYTES;
  const [urgent, setUrgent] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            className="grid gap-3"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!title.trim() || pending || bodyTooLong || (creating && !environmentId)) return;
              setPending(true);
              setError(null);
              const result =
                props.mode === "create"
                  ? await props.submit(title.trim(), environmentId!)
                  : await props.submit(
                      title.trim(),
                      body,
                      alerts ? (urgent ? "urgent" : "important") : undefined,
                    );
              if (result._tag === "Success") {
                close();
                return;
              }
              const failure = squashAtomCommandFailure(result);
              setError(failure instanceof Error ? failure.message : String(failure));
              setPending(false);
            }}
          >
            <label>
              {creating ? "Name" : "Title"}
              <Input
                value={title}
                required
                maxLength={creating ? 128 : 120}
                disabled={pending}
                onChange={(event) => {
                  setTitle(event.currentTarget.value);
                  if (creating) setError(null);
                }}
              />
            </label>
            {creating && machines.length > 1 ? (
              <div>
                <div id={machineLabel}>Machine</div>
                <Select
                  value={environmentId ?? null}
                  items={machines.map(({ label, environmentId }) => ({
                    label,
                    value: environmentId,
                  }))}
                  onValueChange={(value) => setMachine(value ?? undefined)}
                  disabled={pending}
                >
                  <SelectTrigger aria-labelledby={machineLabel}>
                    <SelectValue placeholder="Choose a machine" />
                  </SelectTrigger>
                  <SelectPopup>
                    {machines.map(({ label, environmentId }) => (
                      <SelectItem key={environmentId} value={environmentId}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
            {!creating ? (
              <label>
                Body
                <Textarea
                  value={body}
                  aria-invalid={bodyTooLong}
                  onChange={(event) => setBody(event.currentTarget.value)}
                />
              </label>
            ) : null}
            {bodyTooLong ? (
              <p role="alert" className="text-destructive-foreground">
                Use at most 16 KiB in the post body.
              </p>
            ) : null}
            {!creating && alerts ? (
              <label className="flex items-center gap-2">
                <Checkbox checked={urgent} onCheckedChange={setUrgent} />
                Urgent (P0)
              </label>
            ) : null}
            {error ? (
              <p role="alert" className="text-destructive-foreground">
                {error}
              </p>
            ) : null}
            <Button
              type="submit"
              disabled={pending || !title.trim() || bodyTooLong || (creating && !environmentId)}
            >
              {creating ? "Create channel" : "Publish post"}
            </Button>
          </form>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
