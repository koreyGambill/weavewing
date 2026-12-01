import type { ServerSettingsPatch } from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { SettingsSection } from "./SettingsSection";

/**
 * Multiline instructions saved with an explicit Save. `value` is null when the selected targets
 * disagree. Remount with a scope key so a draft never moves to another environment or project.
 */
export function ThreadTitleInstructionsSettings(props: {
  readonly value: string | null;
  readonly disabled: boolean;
  readonly footer?: string;
  readonly trailing?: ReactNode;
  readonly onChange: (patch: ServerSettingsPatch) => void;
}) {
  // `over` is the saved value the draft was typed against; a newer saved value drops the draft.
  const [draft, setDraft] = useState<{ text: string; over: string | null } | null>(null);
  const draftMatchesValue = draft !== null && draft.over === props.value;
  if (draft !== null && !draftMatchesValue) setDraft(null);
  const activeDraft = draftMatchesValue ? draft.text : null;
  const mixed = props.value === null;
  const trimmed = activeDraft?.trim() ?? null;
  const canSave =
    !props.disabled && trimmed !== null && (mixed ? trimmed !== "" : trimmed !== props.value);
  const canClear = mixed || props.value !== "" || (activeDraft ?? "") !== "";
  return (
    <SettingsSection title="Text generation" trailing={props.trailing} footer={props.footer}>
      <View className="gap-2 px-4 py-3">
        <Text className="text-base text-foreground">Thread title instructions</Text>
        <Text className="text-sm text-foreground-muted">
          Appended to the prompt for new and regenerated thread titles.
        </Text>
        <AppTextInput
          accessibilityLabel="Thread title instructions"
          value={activeDraft ?? props.value ?? ""}
          onChangeText={(text) => setDraft({ text, over: props.value })}
          placeholder={
            mixed
              ? "Mixed. Enter instructions to apply to all selected targets."
              : "Keep titles to a few words. Lead with the main subject."
          }
          editable={!props.disabled}
          multiline
          textAlignVertical="top"
          autoCapitalize="sentences"
          className="min-h-24 rounded-xl px-3 py-2 text-base text-foreground"
        />
        <View className="flex-row items-center justify-end gap-2">
          {canClear ? (
            <Button
              label="Clear"
              accessibilityHint="Remove thread title instructions"
              tone="text"
              disabled={props.disabled}
              onPress={() => {
                setDraft(null);
                if (mixed || props.value !== "") props.onChange({ threadTitleInstructions: "" });
              }}
            />
          ) : null}
          <Button
            label="Save"
            accessibilityHint="Save thread title instructions"
            tone="secondary"
            disabled={!canSave}
            onPress={() => {
              if (canSave && trimmed !== null) props.onChange({ threadTitleInstructions: trimmed });
            }}
          />
        </View>
      </View>
    </SettingsSection>
  );
}
