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
import { readRemovableStatusSource, upsertStatusSource } from "../../state/status-sources";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  statusSourceChangeErrorMessage,
  statusSourceEditDraft,
  statusSourceEditInput,
  statusSourcePolls,
  statusSourceProbesUrl,
  statusSourceTargetOrigin,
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
    reportDefect: false,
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
    const live = readRemovableStatusSource(environmentId, source.config.id);
    if (live === null)
      return setError(
        "This server is not connected or no longer allows status checks. Reconnect it and try again.",
      );
    const next = statusSourceEditInput(live, draft, props.initialSource);
    if (next.kind === "invalid") return setError(next.message);
    if (next.kind === "unchanged") return setOpen(false);
    saving.current = true;
    setPending(true);
    const result = await save({ environmentId, input: next.input });
    saving.current = false;
    setPending(false);
    if (result._tag === "Success") return setOpen(false);
    if (!isAtomCommandInterrupted(result))
      setError(
        statusSourceChangeErrorMessage(
          squashAtomCommandFailure(result),
          "Could not save the check. Try again.",
        ),
      );
  };

  const polls = statusSourcePolls(kind);
  const probesUrl = statusSourceProbesUrl(kind);
  const origin = probesUrl
    ? statusSourceTargetOrigin((source ?? props.initialSource).config.target)
    : null;
  return (
    <Sheet title="Edit status source" open={open} dismissDisabled={pending} onClose={props.onClose}>
      <FitSheet
        header={null}
        avoidsKeyboard
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerClassName="gap-4 px-5 pt-2"
        footer={
          <View className="gap-3">
            {error ? (
              <Notice tone="danger" icon="exclamationmark.triangle" message={error} />
            ) : null}
            <View className="flex-row gap-3">
              <View className="flex-1">
                <Button
                  label="Cancel"
                  fullWidth
                  disabled={pending}
                  onPress={() => setOpen(false)}
                />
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
        {probesUrl ? (
          <>
            {origin ? (
              <View className="gap-1">
                <Text className="text-sm text-foreground-muted">Current URL origin</Text>
                <Text className="text-base text-foreground">{origin}</Text>
                <Text className="text-sm text-foreground-muted">
                  The full URL and headers are stored on the server and never shown.
                </Text>
              </View>
            ) : null}
            <StatusSourceField
              label="Replacement URL"
              value={draft.target}
              hint="Leave blank to keep the saved URL"
              url
              disabled={pending}
              onChange={(target) => edit({ target })}
            />
            <StatusSourceField
              label="Request headers (JSON)"
              value={draft.headers}
              hint="Leave blank to keep the saved headers"
              json
              disabled={pending}
              onChange={(headers) => edit({ headers })}
            />
            <Text className="text-sm text-foreground-muted">
              {
                "A JSON object of header names to values replaces all saved headers. Enter {} to clear them."
              }
            </Text>
          </>
        ) : (
          <Text className="text-sm text-foreground-muted">
            {kind === "command"
              ? "Change the command in the web or desktop app."
              : "Rotate the webhook secret in the web or desktop app."}
          </Text>
        )}
      </FitSheet>
    </Sheet>
  );
}

export function StatusSourceField(props: {
  readonly label: string;
  readonly value: string;
  readonly hint?: string;
  readonly numeric?: boolean;
  /** Takes a URL, which can carry credentials: no autocapitalization, autocorrection or autofill. */
  readonly url?: boolean;
  /** Takes JSON that can carry credentials: multiline, with no autocorrection or autofill. */
  readonly json?: boolean;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const verbatim = props.url || props.json;
  return (
    <View className="gap-1.5">
      <Text className="text-sm text-foreground-muted">{props.label}</Text>
      <AppTextInput
        accessibilityLabel={props.label}
        accessibilityHint={props.hint}
        value={props.value}
        editable={!props.disabled}
        keyboardType={props.numeric ? "number-pad" : props.url ? "url" : "default"}
        multiline={props.json}
        {...(verbatim
          ? {
              autoCapitalize: "none" as const,
              autoCorrect: false,
              spellCheck: false,
              autoComplete: "off" as const,
              importantForAutofill: "no" as const,
              textContentType: "none" as const,
            }
          : {})}
        placeholder={props.hint}
        onChangeText={props.onChange}
      />
    </View>
  );
}
