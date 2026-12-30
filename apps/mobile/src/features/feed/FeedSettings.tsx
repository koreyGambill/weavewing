import type { Channel, EnvironmentId } from "@weave/contracts";
import { useState } from "react";
import { Alert, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import {
  isNotifyChoiceLocked,
  notifyChoice,
  popUpsLeaveOutOrdinary,
  savedNotifySettings,
  withNotifyChoice,
  type NotifyChoice,
} from "@weave/shared/channelNotify";
import { useNowMinuteMs } from "../../lib/clock";
import { feedMutedText } from "./feedMute";
import { updateFeed } from "./updateFeed";

const aboutOptions = [
  { value: "all", label: "All posts" },
  { value: "me", label: "Only for me" },
] as const;
const notifyOptions = [
  { value: "never", label: "Never" },
  { value: "every-post", label: "Every post" },
  { value: "failures-and-warnings", label: "Issues" },
] as const;

export function FeedSettings({
  environmentId,
  channel,
  onDone,
  onDelete,
}: {
  environmentId: EnvironmentId;
  channel: Channel | undefined;
  onDone: () => void;
  onDelete: () => void;
}) {
  const [name, setName] = useState(channel?.name ?? "");
  const [opened] = useState(channel?.settings);
  const [settings, setSettings] = useState(opened);
  const now = useNowMinuteMs();
  const mutedText = channel && feedMutedText(channel, new Date(now));
  const [history, setHistory] = useState(String(channel?.settings.historyDays ?? ""));
  const [rate, setRate] = useState(String(channel?.settings.postsPerHour ?? ""));
  const [guidance, setGuidance] = useState(channel?.settings.guidance ?? "");
  const [saving, setSaving] = useState(false);
  const choose = (part: Partial<NotifyChoice>) =>
    setSettings(
      (current) =>
        current &&
        channel &&
        withNotifyChoice(
          // The mute may have changed since the form opened.
          { ...current, unreadDot: channel.settings.unreadDot },
          { ...notifyChoice(current), ...part },
        ),
    );
  const valid =
    name.trim().length > 0 &&
    (!settings ||
      (validInteger(history, 3650) &&
        (validInteger(rate, 600) ||
          (!rate.trim() && channel?.settings.postsPerHour === undefined))));
  const save = async () => {
    setSaving(true);
    if (channel && settings && opened) {
      const saved = savedNotifySettings(opened, settings, channel.settings);
      const { guidance: _guidance, postsPerHour: _rate, ...remaining } = saved.settings;
      const ok = await updateFeed(environmentId, {
        type: "channel.set-settings",
        channelId: channel.id,
        ...saved,
        settings: {
          ...remaining,
          historyDays: Number(history),
          ...(rate.trim() ? { postsPerHour: Number(rate) } : {}),
          ...(guidance.trim() ? { guidance: guidance.trim() } : {}),
        },
      });
      if (
        !ok ||
        (channel.kind !== "alerts" &&
          name.trim() !== channel.name &&
          !(await updateFeed(environmentId, {
            type: "channel.rename",
            channelId: channel.id,
            name: name.trim(),
          })))
      ) {
        setSaving(false);
        return;
      }
    } else if (!(await updateFeed(environmentId, { type: "channel.create", name: name.trim() }))) {
      setSaving(false);
      return;
    }
    onDone();
  };
  return (
    <FitSheet
      header={null}
      avoidsKeyboard
      keyboardShouldPersistTaps="always"
      keyboardDismissMode="interactive"
      contentContainerClassName="gap-3 px-4 pt-2"
    >
      {channel?.kind !== "alerts" ? (
        <Field label="Channel name" value={name} onChangeText={setName} maxLength={128} />
      ) : null}
      {settings ? (
        <>
          <Button
            label={settings.mustAcknowledge ? "Must acknowledge · On" : "Must acknowledge · Off"}
            onPress={() => setSettings({ ...settings, mustAcknowledge: !settings.mustAcknowledge })}
          />
          {settings.mustAcknowledge && channel?.kind === "feed" ? (
            <Text className="text-sm text-foreground-secondary">
              Posts that wait for you always count at the Channels button.
            </Text>
          ) : null}
          {mutedText ? (
            <Text className="text-sm text-foreground-secondary">{mutedText}</Text>
          ) : null}
          {channel?.kind === "alerts" ? (
            <>
              <Button
                label={settings.raiseBell ? "Raise the bell · On" : "Raise the bell · Off"}
                onPress={() => setSettings({ ...settings, raiseBell: !settings.raiseBell })}
              />
              <Text>Desktop notifications</Text>
              <SegmentedControl
                role="tab"
                selected={settings.notify}
                options={notifyOptions}
                onSelect={(notify) => setSettings({ ...settings, notify })}
              />
            </>
          ) : channel && isNotifyChoiceLocked(channel) ? (
            <>
              <Text>What counts as new</Text>
              <Text className="text-sm text-foreground-secondary">
                This computer needs an update to change this while the channel is muted.
              </Text>
            </>
          ) : (
            <>
              <Text>What counts as new</Text>
              <SegmentedControl
                role="tab"
                selected={notifyChoice(settings).about}
                options={aboutOptions}
                onSelect={(about) => choose({ about })}
              />
              <Text className="text-sm text-foreground-secondary">
                {notifyChoice(settings).about === "all"
                  ? "Every new post counts at the Channels button."
                  : "Answers to you, failures and warnings count. Other posts show in the list."}
              </Text>
              <Button
                label={`Desktop notifications · ${notifyChoice(settings).popUps ? "On" : "Off"}`}
                onPress={() => choose({ popUps: !notifyChoice(settings).popUps })}
              />
              {popUpsLeaveOutOrdinary(settings) ? (
                <Text className="text-sm text-foreground-secondary">
                  For answers to you, failures and warnings, as set before. Turn it off and on for
                  all posts.
                </Text>
              ) : null}
            </>
          )}
          <Field label="History (1–3650 days)" value={history} onChangeText={setHistory} numeric />
          <Field label="Posts per hour (1–600)" value={rate} onChangeText={setRate} numeric />
          <Field
            label="Guidance for agents"
            value={guidance}
            onChangeText={(value) =>
              setGuidance(value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " "))
            }
            maxLength={280}
          />
        </>
      ) : null}
      <Button
        label={channel ? "Save" : "Create channel"}
        tone="primary"
        disabled={!valid}
        loading={saving}
        onPress={() => void save()}
      />
      {channel?.kind === "feed" ? (
        <Button
          label="Delete channel"
          tone="danger"
          disabled={saving}
          onPress={() =>
            Alert.alert(
              "Delete channel?",
              `“${channel.name}” and its posts will be deleted permanently.`,
              [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Delete",
                  style: "destructive",
                  onPress: () => {
                    setSaving(true);
                    void updateFeed(environmentId, {
                      type: "channel.delete",
                      channelId: channel.id,
                    }).then((ok) => {
                      if (ok) onDelete();
                      else setSaving(false);
                    });
                  },
                },
              ],
            )
          }
        />
      ) : null}
    </FitSheet>
  );
}

function validInteger(value: string, maximum: number) {
  return /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= maximum;
}

function Field({
  label,
  value,
  onChangeText,
  maxLength,
  numeric,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  maxLength?: number;
  numeric?: boolean;
}) {
  return (
    <View className="gap-1">
      <Text>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        maxLength={maxLength}
        keyboardType={numeric ? "number-pad" : "default"}
        className="min-h-12 rounded-lg bg-secondary px-3 text-foreground"
      />
    </View>
  );
}
