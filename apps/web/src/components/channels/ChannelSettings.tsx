import * as Schema from "effect/Schema";
import { ChannelError, MAX_CHANNEL_BODY_BYTES } from "@weave/contracts";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import { Textarea } from "../ui/textarea";
import type { Channel, ChannelDispatchInput } from "@weave/contracts";
import { useId, useState } from "react";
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
  const defaultPostsPerHour = channel.kind === "alerts" ? 10 : 60;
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
                ...(trimmed ? { guidance: trimmed } : {}),
                ...(configuredPostsPerHour !== undefined || limit !== defaultPostsPerHour
                  ? { postsPerHour: limit }
                  : {}),
              };
              if (
                await mutate({
                  type: "channel.set-settings",
                  channelId: channel.id,
                  settings: next,
                })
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
                <p role="alert" className="text-xs text-destructive">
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
                <input
                  type="checkbox"
                  checked={settings[key]}
                  disabled={saving}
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
            <div className="grid gap-1">
              <label htmlFor={`${postsPerHourHelpId}-input`}>Posts per hour, per sender</label>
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
                Each sender can publish this many posts to this channel in an hour. The default is{" "}
                {defaultPostsPerHour}.
              </p>
            </div>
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

const isChannelError = Schema.is(ChannelError);

/** Creates an empty channel or publishes a post and displays the server's validation errors. */
export function ChannelWriteDialog({
  mode,
  alerts,
  close,
  submit,
}: {
  mode: "create" | "post";
  alerts: boolean;
  close: () => void;
  submit: (
    title: string,
    body: string,
    importance?: "urgent" | "important",
  ) => Promise<AtomCommandResult<unknown, unknown>>;
}) {
  const creating = mode === "create";
  const heading = creating ? "New channel" : "New post";
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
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
              if (!title.trim() || pending) return;
              setPending(true);
              setError(null);
              const result = await submit(
                title.trim(),
                body,
                !creating && alerts ? (urgent ? "urgent" : "important") : undefined,
              );
              if (result._tag === "Success") {
                close();
                return;
              }
              const failure = squashAtomCommandFailure(result);
              setError(
                isChannelError(failure) && failure.reason === "channel-limit"
                  ? "This environment has reached its 100-channel limit."
                  : failure instanceof Error
                    ? failure.message
                    : String(failure),
              );
              setPending(false);
            }}
          >
            <label>
              {creating ? "Name" : "Title"}
              <Input
                value={title}
                required
                maxLength={creating ? 128 : 120}
                onChange={(event) => setTitle(event.currentTarget.value)}
              />
            </label>
            {!creating ? (
              <label>
                Body
                <Textarea
                  value={body}
                  maxLength={MAX_CHANNEL_BODY_BYTES}
                  onChange={(event) => setBody(event.currentTarget.value)}
                />
              </label>
            ) : null}
            {!creating && alerts ? (
              <label>
                <input
                  type="checkbox"
                  checked={urgent}
                  onChange={(event) => setUrgent(event.currentTarget.checked)}
                />{" "}
                Urgent (P0)
              </label>
            ) : null}
            {error ? (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            ) : null}
            <Button type="submit" disabled={pending || !title.trim()}>
              {creating ? "Create channel" : "Publish post"}
            </Button>
          </form>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
