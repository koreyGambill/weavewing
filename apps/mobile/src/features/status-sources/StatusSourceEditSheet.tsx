import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, StatusSource } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { Notice } from "../../components/ui/Notice";
import { Sheet } from "../../components/ui/Sheet";
import { upsertStatusSource } from "../../state/status-sources";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  statusSourceEditDraft,
  statusSourceEditInput,
  statusSourcePolls,
  statusSourceSaveErrorMessage,
  type StatusSourceEditDraft,
} from "./statusSources.logic";

export function StatusSourceEditSheet(props: {
  readonly environmentId: EnvironmentId;
  /** The live row for the edited ID, or null once it is gone or out of the page's scope. */
  readonly source: StatusSource | null;
  readonly initialSource: StatusSource;
  readonly onClose: () => void;
}) {
  const { environmentId, source } = props;
  const kind = (source ?? props.initialSource).config.kind;
  const canEdit = useAtomValue(upsertStatusSource.permissionAtom(environmentId, { kind }));
  const save = useAtomCommand(upsertStatusSource, {
    label: "status source edit",
    reportFailure: false,
  });
  const [draft, setDraft] = useState(() => statusSourceEditDraft(props.initialSource));
  const [open, setOpen] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saving = useRef(false);
  const edit = (patch: Partial<StatusSourceEditDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  };

  const submit = async () => {
    if (saving.current || source === null || !canEdit) return;
    const next = statusSourceEditInput(source, draft, props.initialSource);
    if (next.kind === "invalid") return setError(next.message);
    if (next.kind === "unchanged") return setOpen(false);
    saving.current = true;
    setPending(true);
    const result = await save({ environmentId, input: next.input });
    saving.current = false;
    setPending(false);
    if (result._tag === "Success") return setOpen(false);
    if (!isAtomCommandInterrupted(result))
      setError(statusSourceSaveErrorMessage(squashAtomCommandFailure(result)));
  };

  const polls = statusSourcePolls(kind);
  return (
    <Sheet title="Edit status source" open={open} dismissDisabled={pending} onClose={props.onClose}>
      <FitSheet
        header={null}
        avoidsKeyboard
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerClassName="gap-4 px-5 pt-2"
        footer={
          <View className="flex-row gap-3">
            <View className="flex-1">
              <Button label="Cancel" fullWidth disabled={pending} onPress={() => setOpen(false)} />
            </View>
            <View className="flex-1">
              <Button
                label="Save"
                tone="primary"
                fullWidth
                loading={pending}
                disabled={pending || source === null || !canEdit}
                onPress={() => void submit()}
              />
            </View>
          </View>
        }
      >
        {source === null ? (
          <Notice
            tone="danger"
            icon="exclamationmark.triangle"
            message="This source is no longer available here, so it cannot be saved."
          />
        ) : !canEdit ? (
          <Notice
            message={
              kind === "command"
                ? "Editing a command check needs settings and terminal access on this server."
                : "Editing status sources needs settings access on this server."
            }
          />
        ) : error ? (
          <Notice tone="danger" icon="exclamationmark.triangle" message={error} />
        ) : null}
        <StatusSourceField
          label="Name"
          value={draft.name}
          disabled={pending}
          onChange={(name) => edit({ name })}
        />
        {polls ? (
          <>
            <StatusSourceField
              label="Interval (seconds)"
              value={draft.intervalSeconds}
              hint="30 to 86400"
              numeric
              disabled={pending}
              onChange={(intervalSeconds) => edit({ intervalSeconds })}
            />
            <StatusSourceField
              label="Timeout (seconds)"
              value={draft.timeoutSeconds}
              hint="1 to 60"
              numeric
              disabled={pending}
              onChange={(timeoutSeconds) => edit({ timeoutSeconds })}
            />
          </>
        ) : null}
        <Text className="text-sm text-foreground-muted">
          Change the URL, command or headers in the web or desktop app.
        </Text>
      </FitSheet>
    </Sheet>
  );
}

export function StatusSourceField(props: {
  readonly label: string;
  readonly value: string;
  readonly hint?: string;
  readonly numeric?: boolean;
  /** Takes a URL: no autocapitalization or autocorrection. */
  readonly url?: boolean;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <View className="gap-1.5">
      <Text className="text-sm text-foreground-muted">{props.label}</Text>
      <AppTextInput
        accessibilityLabel={props.label}
        accessibilityHint={props.hint}
        value={props.value}
        editable={!props.disabled}
        keyboardType={props.numeric ? "number-pad" : props.url ? "url" : "default"}
        autoCapitalize={props.url ? "none" : undefined}
        autoCorrect={props.url ? false : undefined}
        placeholder={props.hint}
        onChangeText={props.onChange}
      />
    </View>
  );
}
