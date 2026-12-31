import type { ChannelBanner, ChannelDispatchInput } from "@weave/contracts";
import {
  isNotifyChoiceLocked,
  notifyChoice,
  popUpsLeaveOutOrdinary,
  savedNotifySettings,
  withNotifyChoice,
  type NotifyChoice,
} from "@weave/shared/channelNotify";
import { ChevronDownIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import type { ChannelEntry } from "../../state/channels";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { ChannelMuteItems, useMutedText } from "./ChannelMute";
import { useChannelPreferences } from "./channelPreferences";
import { channelViewKey } from "./channelRows";
import { ConfirmDelete } from "./ChannelDialogs";
import { ChannelSubscriptions } from "./ChannelSubscriptions";
import { useChannelListener } from "./useChannelListener";

const ABOUT = [
  { value: "all", label: "All messages", help: "Every new message counts at the Channels button." },
  {
    value: "me",
    label: "Only what is for me",
    help: "Answers to you, failures and warnings count. Other messages show in the list.",
  },
] as const;
const ALERT_POP_UPS = [
  { value: "never", label: "Never" },
  { value: "every-post", label: "Every message" },
  { value: "failures-and-warnings", label: "Failures and warnings" },
] as const;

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
    { value: "high", label: "Before other channels" },
    { value: "normal", label: "Normal" },
  ],
} as const;
const BANNER_LABELS = { size: "Banner", color: "Banner color", priority: "Banner priority" };

/** How this channel's open alerts show across the app; color and priority need a banner. */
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
    <SettingLine
      key={field}
      label={BANNER_LABELS[field]}
      {...(field === "size" ? { help: "Shows an open alert of this channel across the app." } : {})}
    >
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
    </SettingLine>
  ));
}

/** One setting: what it is at the left and its control at the right. */
export function SettingLine({
  label,
  help,
  children,
}: {
  label: ReactNode;
  help?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t py-2.5">
      <div className="min-w-40 flex-1">
        <div>{label}</div>
        {help ? <div className="text-xs text-muted-foreground">{help}</div> : null}
      </div>
      <div className="flex w-44 max-w-full shrink-0 justify-end">{children}</div>
    </div>
  );
}

/** A choice among a few values. */
export function SettingSelect<Value extends string>({
  label,
  value,
  items,
  disabled = false,
  onChange,
}: {
  label: string;
  value: Value;
  items: readonly { value: Value; label: string }[];
  disabled?: boolean;
  onChange: (value: Value) => void;
}) {
  return (
    <Select
      items={items}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next) onChange(next);
      }}
    >
      <SelectTrigger aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Edits everything a channel can be set to. It stays open after saving. */
export function ChannelSettingsForm({
  entry,
  mutate,
}: {
  entry: ChannelEntry;
  mutate: (input: ChannelDispatchInput) => Promise<boolean>;
}) {
  const { environmentId, channel } = entry;
  const viewKey = channelViewKey(entry);
  const apart = useChannelPreferences((state) => state.apart);
  const [name, setName] = useState(channel.name);
  const [historyDays, setHistoryDays] = useState(String(channel.settings.historyDays));
  const [opened, setOpened] = useState(channel.settings);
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
  const alerts = channel.kind === "alerts";
  const choice = notifyChoice(settings);
  const locked = isNotifyChoiceLocked(channel);
  // The mute may have changed since the form opened, also in the form itself.
  const { unreadDot } = channel.settings;
  const choose = (part: Partial<NotifyChoice>) =>
    setSettings(withNotifyChoice({ ...settings, unreadDot }, { ...choice, ...part }));
  return (
    <form
      className="flex min-h-0 flex-1 flex-col text-sm"
      onSubmit={async (event) => {
        event.preventDefault();
        const error = invalidGuidance(guidance);
        if (error || saving) {
          setGuidanceError(error);
          return;
        }
        const limit = Number(postsPerHour);
        if (!Number.isInteger(limit) || limit < MIN_POSTS_PER_HOUR || limit > MAX_POSTS_PER_HOUR)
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
        const saved = savedNotifySettings(opened, settings, channel.settings);
        const { guidance: draft, ...attention } = saved.settings;
        const trimmed = draft?.trim();
        const next = {
          ...attention,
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
            ...saved,
            settings: next,
          })) &&
          (await listener.save())
        ) {
          setOpened(settings);
          toastManager.add({ type: "success", title: "Saved channel settings" });
        }
        setSaving(false);
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
        <h2 className="pe-8 pt-4 pb-3 text-base font-semibold wrap-anywhere">
          {alerts ? channel.name : `# ${channel.name}`}
        </h2>
        {alerts ? null : (
          <SettingLine label={<label htmlFor={`${guidanceHelpId}-name`}>Name</label>}>
            <Input
              id={`${guidanceHelpId}-name`}
              required
              maxLength={128}
              value={name}
              disabled={saving}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </SettingLine>
        )}
        <SettingLine
          label="Mute"
          help={mutedText === null ? "Stays quiet and keeps every message." : `${mutedText}.`}
        >
          <Menu>
            <MenuTrigger render={<Button type="button" size="sm" variant="outline" />}>
              {mutedText === null ? "Not muted" : "Muted"}
              <ChevronDownIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              <ChannelMuteItems entries={[entry]} />
            </MenuPopup>
          </Menu>
        </SettingLine>
        {alerts ? (
          <SettingLine label="Desktop notifications" help="Pop-ups for new alerts.">
            <SettingSelect
              label="Desktop notifications"
              value={settings.notify}
              items={ALERT_POP_UPS}
              disabled={saving}
              onChange={(notify) => setSettings({ ...settings, notify })}
            />
          </SettingLine>
        ) : (
          <>
            <div className="border-t py-2.5">
              <div id={`${guidanceHelpId}-counts`} className="pb-1.5">
                What counts as new
                {locked ? (
                  <div className="text-xs text-muted-foreground">
                    This computer needs an update to change this while the channel is muted.
                  </div>
                ) : null}
              </div>
              <RadioGroup
                aria-labelledby={`${guidanceHelpId}-counts`}
                density="compact"
                value={choice.about}
                disabled={saving || locked}
                onValueChange={(about) => choose({ about })}
              >
                {ABOUT.map(({ value, label, help }) => (
                  <label
                    key={value}
                    className="-mx-2.5 flex items-start gap-2.5 rounded-lg p-2.5 has-data-checked:bg-accent"
                  >
                    <span className="flex pt-0.5">
                      <Radio value={value} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block">{label}</span>
                      <span className="block text-xs text-muted-foreground">{help}</span>
                    </span>
                  </label>
                ))}
              </RadioGroup>
            </div>
            <SettingLine
              label="Desktop notifications"
              help={
                popUpsLeaveOutOrdinary(settings)
                  ? "For answers to you, failures and warnings, as set before. Turn it off and on for all messages."
                  : "For whatever counts above."
              }
            >
              <Switch
                aria-label="Desktop notifications"
                checked={choice.popUps}
                disabled={saving || locked}
                onCheckedChange={(popUps) => choose({ popUps })}
              />
            </SettingLine>
          </>
        )}
        <SettingLine label="Mix into “All”" help="On this device.">
          <Switch
            aria-label="Mix into All"
            checked={!apart.includes(viewKey)}
            onCheckedChange={(mixed) =>
              useChannelPreferences.setState({
                apart: mixed ? apart.filter((key) => key !== viewKey) : [...apart, viewKey],
              })
            }
          />
        </SettingLine>
        <SettingLine
          label="Must acknowledge"
          help={
            alerts
              ? "Each alert waits until you confirm it."
              : "Each message waits until you confirm it, and always counts at the Channels button."
          }
        >
          <Switch
            aria-label="Must acknowledge"
            checked={alerts || settings.mustAcknowledge}
            disabled={saving || alerts}
            onCheckedChange={(mustAcknowledge) => setSettings({ ...settings, mustAcknowledge })}
          />
        </SettingLine>
        {alerts ? (
          <SettingLine label="Raise the bell" help="Alerts that wait count at the Channels button.">
            <Switch
              aria-label="Raise the bell"
              checked={settings.raiseBell}
              disabled={saving}
              onCheckedChange={(raiseBell) => setSettings({ ...settings, raiseBell })}
            />
          </SettingLine>
        ) : null}
        {settings.banner ? (
          <BannerSettings
            banner={settings.banner}
            disabled={saving}
            onChange={(banner) => setSettings({ ...settings, banner })}
          />
        ) : null}
        {alerts ? null : (
          <SettingLine
            label={<label htmlFor={`${postsPerHourHelpId}-days`}>Keep messages (days)</label>}
            help="Older ones are deleted."
          >
            <Input
              id={`${postsPerHourHelpId}-days`}
              type="number"
              min={1}
              max={3650}
              step={1}
              required
              disabled={saving}
              value={historyDays}
              onChange={(event) => setHistoryDays(event.currentTarget.value)}
            />
          </SettingLine>
        )}
        <SettingLine
          label={<label htmlFor={`${postsPerHourHelpId}-input`}>Messages per hour</label>}
          help={`At most, from all senders together. The default is ${defaultPostsPerHour}.`}
        >
          <Input
            id={`${postsPerHourHelpId}-input`}
            type="number"
            min={MIN_POSTS_PER_HOUR}
            max={MAX_POSTS_PER_HOUR}
            step={1}
            required
            disabled={saving}
            value={postsPerHour}
            onChange={(event) => setPostsPerHour(event.currentTarget.value)}
          />
        </SettingLine>
        <div className="grid gap-4 border-t py-3">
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
          {listener.field(saving)}
          {alerts ? null : (
            <ChannelSubscriptions
              environmentId={environmentId}
              value={settings.subscriptions ?? []}
              disabled={saving}
              onChange={(subscriptions) => setSettings({ ...settings, subscriptions })}
            />
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t px-5 py-3">
        <Button type="submit" size="sm" disabled={saving || !name.trim()}>
          Save
        </Button>
        {alerts ? null : (
          <Button
            type="button"
            size="sm"
            variant="destructive-outline"
            disabled={saving}
            onClick={() => setDeleting(true)}
          >
            Delete channel
          </Button>
        )}
      </div>
      {deleting ? (
        <ConfirmDelete
          title="Delete channel?"
          name={channel.name}
          close={() => setDeleting(false)}
          remove={() => mutate({ type: "channel.delete", channelId: channel.id })}
        />
      ) : null}
    </form>
  );
}
