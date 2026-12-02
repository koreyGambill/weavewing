import type { ServerSettingsPatch } from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { cn } from "../../../lib/cn";
import { SettingsSection } from "./SettingsSection";

type TitleDraft = {
  readonly text: string;
  readonly over: readonly string[];
  readonly submission?: { readonly value: string };
  readonly saved?: boolean;
};

/**
 * Multiline instructions saved with an explicit Save. `value` is null when the selected targets
 * disagree. Remount with a scope key so a draft never moves to another environment or project.
 * `children` are other text generation rows, shown above the instructions.
 */
export function ThreadTitleInstructionsSettings(props: {
  readonly value: string | null;
  readonly savedValues: readonly string[];
  readonly disabled: boolean;
  readonly footer?: string;
  readonly trailing?: ReactNode;
  readonly onChange: (patch: ServerSettingsPatch) => Promise<boolean>;
  readonly children?: ReactNode;
}) {
  const [draft, setDraft] = useState<TitleDraft | null>(null);
  let activeDraft = draft;
  if (
    draft !== null &&
    (props.savedValues.length !== draft.over.length ||
      props.savedValues.some((value, index) => value !== draft.over[index]))
  ) {
    const submitted = draft.submission?.value;
    // A partial write can advance each destination separately. Any other edit invalidates the draft.
    activeDraft =
      submitted !== undefined &&
      props.value !== draft.text.trim() &&
      props.savedValues.length === draft.over.length &&
      props.savedValues.every((value, index) => value === draft.over[index] || value === submitted)
        ? { ...draft, over: props.savedValues }
        : null;
    setDraft(activeDraft);
  }
  const mixed = props.value === null;
  const trimmed = activeDraft?.text.trim() ?? null;
  const canSave =
    !props.disabled &&
    activeDraft?.saved !== true &&
    trimmed !== null &&
    (mixed ? trimmed !== "" : trimmed !== props.value);
  const canClear = mixed || props.value !== "";
  const save = (value: string) => {
    const submission = { value };
    setDraft({ text: value, over: props.savedValues, submission });
    void props.onChange({ threadTitleInstructions: value }).then((saved) => {
      if (saved) {
        setDraft((current) =>
          current?.submission === submission && current.text === value
            ? { ...current, saved }
            : current,
        );
      }
    });
  };
  return (
    <SettingsSection title="Text generation" trailing={props.trailing} footer={props.footer}>
      {props.children}
      <View className={cn("gap-2 px-4 py-3", props.children && "border-t border-border-subtle")}>
        <Text className="text-base text-foreground">Thread title instructions</Text>
        <Text className="text-sm text-foreground-muted">
          Appended to the prompt for new and regenerated thread titles.
        </Text>
        <AppTextInput
          accessibilityLabel="Thread title instructions"
          value={activeDraft?.text ?? props.value ?? ""}
          onChangeText={(text) =>
            setDraft((current) => ({ ...current, text, over: props.savedValues, saved: false }))
          }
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
              onPress={() => save("")}
            />
          ) : null}
          <Button
            label="Save"
            accessibilityHint="Save thread title instructions"
            tone="secondary"
            disabled={!canSave}
            onPress={() => {
              if (canSave && trimmed !== null) save(trimmed);
            }}
          />
        </View>
      </View>
    </SettingsSection>
  );
}
