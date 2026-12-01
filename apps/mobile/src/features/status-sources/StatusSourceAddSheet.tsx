import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { View } from "react-native";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Notice } from "../../components/ui/Notice";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { readStatusSourceHostReady, upsertStatusSource } from "../../state/status-sources";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { StatusSourceField } from "./StatusSourceEditSheet";
import {
  statusSourceAddDraft,
  statusSourceAddInput,
  statusSourceChangeErrorMessage,
  type StatusSourceAddDraft,
  type StatusSourceAddKind,
} from "./statusSources.logic";

/** An environment in the Settings scope that can take a new status source. */
export interface StatusSourceDestination {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machineKind: EnvironmentMachineKind;
  /** The server mirrors shared sources to the environments that link to it. */
  readonly sharing: boolean;
}

const KIND_OPTIONS: ReadonlyArray<{ readonly value: StatusSourceAddKind; readonly label: string }> =
  [
    { value: "wing-status", label: "Wing status" },
    { value: "http-health", label: "HTTP health" },
  ];

const URL_PLACEHOLDER: Record<StatusSourceAddKind, string> = {
  "wing-status": "http://127.0.0.1:4791/api/status",
  "http-health": "http://127.0.0.1:8080/health",
};

export function StatusSourceAddSheet(props: {
  /** The live destinations; one that drops out can no longer be added to. */
  readonly destinations: ReadonlyArray<StatusSourceDestination>;
  readonly onClose: () => void;
}) {
  const add = useAtomCommand(upsertStatusSource, {
    label: "status source add",
    reportFailure: false,
    reportDefect: false,
  });
  const [selected, setSelected] = useState(() => props.destinations[0] ?? null);
  const [draft, setDraft] = useState(statusSourceAddDraft);
  const [open, setOpen] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saving = useRef(false);
  const destination =
    props.destinations.find((entry) => entry.environmentId === selected?.environmentId) ?? null;
  const edit = (patch: Partial<StatusSourceAddDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  };

  const submit = async () => {
    if (saving.current) return;
    if (destination === null) return setError("Choose an environment that can run status checks.");
    if (!readStatusSourceHostReady(destination.environmentId))
      return setError(
        `${destination.label} is not connected or no longer allows status checks. Reconnect it or choose another environment.`,
      );
    const next = statusSourceAddInput(draft, destination.sharing);
    if (next.kind === "invalid") return setError(next.message);
    saving.current = true;
    setPending(true);
    const result = await add({ environmentId: destination.environmentId, input: next.input });
    saving.current = false;
    setPending(false);
    if (result._tag === "Success") return setOpen(false);
    if (!isAtomCommandInterrupted(result))
      setError(
        statusSourceChangeErrorMessage(
          squashAtomCommandFailure(result),
          "Could not add the check. Try again.",
        ),
      );
  };

  return (
    <Sheet title="Add status check" open={open} dismissDisabled={pending} onClose={props.onClose}>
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
                  label="Add check"
                  tone="primary"
                  fullWidth
                  loading={pending}
                  disabled={pending || destination === null}
                  onPress={() => void submit()}
                />
              </View>
            </View>
          </View>
        }
      >
        <SettingsSection title="Runs on">
          {destination === null && selected ? (
            <Text accessibilityRole="alert" className="px-4 py-3 text-sm text-foreground-muted">
              {selected.label} is unavailable.
            </Text>
          ) : null}
          {props.destinations.length > 1 ||
          (destination === null && props.destinations.length > 0) ? (
            props.destinations.map((entry, index) => (
              <ListChoiceRow
                key={entry.environmentId}
                label={entry.label}
                leading={
                  <EnvironmentMachineSymbol
                    kind={entry.machineKind}
                    size={18}
                    tintColorClassName="accent-foreground-muted"
                  />
                }
                selected={entry.environmentId === destination?.environmentId}
                separated={index > 0}
                disabled={pending}
                onPress={() => {
                  setSelected(entry);
                  setError(null);
                }}
              />
            ))
          ) : (
            <Text className="px-4 py-3 text-base text-foreground">
              {destination?.label ?? "No environments available"}
            </Text>
          )}
          {destination?.sharing ? (
            <View className="border-t border-border-subtle">
              <ListToggleRow
                label="Share with linked machines"
                description={`Machines that link to ${destination.label} show this check and alert when it fails.`}
                value={draft.shared}
                disabled={pending}
                onValueChange={(shared) => edit({ shared })}
              />
            </View>
          ) : null}
        </SettingsSection>
        <SegmentedControl
          options={KIND_OPTIONS}
          selected={draft.kind}
          onSelect={(kind) => {
            if (!pending) edit({ kind });
          }}
        />
        <StatusSourceField
          label="Name"
          value={draft.name}
          disabled={pending}
          onChange={(name) => edit({ name })}
        />
        <StatusSourceField
          label="URL"
          value={draft.target}
          hint={URL_PLACEHOLDER[draft.kind]}
          url
          disabled={pending}
          onChange={(target) => edit({ target })}
        />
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
        <Text className="text-sm text-foreground-muted">
          {destination
            ? `The URL must be reachable from ${destination.label}. Add headers, commands or webhooks in the web or desktop app.`
            : "Add headers, commands or webhooks in the web or desktop app."}
        </Text>
      </FitSheet>
    </Sheet>
  );
}
