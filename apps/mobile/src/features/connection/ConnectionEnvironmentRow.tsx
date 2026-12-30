import * as Dialog from "../../components/ui/Dialog";
import { ConnectionTraceId } from "./ConnectionTraceId";
import { SymbolView } from "../../components/ui/AppSymbol";
import {
  connectionNeedsPairing,
  hasSavedBearerRoute,
  hostFreezeNotice,
  serverProofSentences,
} from "@weave/client-runtime/connection";
import type { AtomCommandResult } from "@weave/client-runtime/state/runtime";
import { type EnvironmentId, resolveEnvironmentMachineKind } from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";
import Animated, { FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";

import { AppText as Text } from "../../components/ui/AppText";
import { EnvironmentAccentDot } from "../../components/EnvironmentAccent";
import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { useEnvironmentAccent } from "../../state/environment-accents";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { environmentCatalog } from "../../connection/catalog";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";
import { serverEnvironment } from "../../state/server";
import { environmentPresentations } from "../../state/presentation";
import { retryAttemptLabel } from "./connectionTone";
import { ConnectionDiagnosisDetails, useConnectionDiagnosis } from "./ConnectionDiagnosisDetails";
import { ConnectionFormField } from "./ConnectionFormField";
import { ConnectionStatusDot } from "./ConnectionStatusDot";
import { DeleteSavedDataButton } from "./DeleteSavedDataButton";
import { environmentStatusText } from "./environmentStatusText";
import { usePairAgain } from "./usePairAgain";

function connectionStatusLabel(environment: ConnectedEnvironmentSummary): string | null {
  if (!environment.isEnabled && environment.connectionState !== "unsupported") {
    return "Off";
  }
  return environmentStatusText({
    phase: environment.connectionState,
    error: environment.connectionError,
    traceId: environment.connectionErrorTraceId,
  });
}

export function ConnectionEnvironmentRow(props: {
  readonly environment: ConnectedEnvironmentSummary;
  readonly expanded: boolean;
  readonly opensDetails?: boolean;
  readonly onToggle: () => void;
  readonly onReconnect: (environmentId: EnvironmentId) => void;
  readonly onRemove: (environmentId: EnvironmentId) => void;
  readonly onSetEnabled: (environmentId: EnvironmentId, enabled: boolean) => void;
  readonly onUpdate: (
    environmentId: EnvironmentId,
    updates: { readonly label: string; readonly displayUrl: string },
  ) => Promise<AtomCommandResult<unknown, unknown>>;
}) {
  const pairAgain = usePairAgain(props.environment.environmentId);
  const accent = useEnvironmentAccent(props.environment.environmentId);
  const [url, setUrl] = useState(props.environment.displayUrl);
  const serverConfig = useAtomValue(
    serverEnvironment.configValueAtom(props.environment.environmentId),
  );
  const unsupported = props.environment.connectionState === "unsupported";
  const presentation = useAtomValue(
    environmentPresentations.presentationAtom(props.environment.environmentId),
  );
  // The user edits the name itself, without what the lists add to tell equal names apart.
  const [label, setLabel] = useState(
    presentation?.entry.target.label ?? props.environment.environmentLabel,
  );
  const proofSentences = serverProofSentences(
    useAtomValue(environmentCatalog.serverProofsValueAtom(props.environment.environmentId)),
    useNowMinuteMs(),
  );
  const canRetry = presentation !== null && hasSavedBearerRoute(presentation.entry);
  const { diagnosis, state: connectionState } = useConnectionDiagnosis(
    props.environment.environmentId,
    presentation,
  );
  const retryLabel = retryAttemptLabel(connectionState);
  const enabled = props.environment.isEnabled && !unsupported;
  const needsPairing = enabled && connectionNeedsPairing(props.environment.connectionState);
  const statusLabel = connectionStatusLabel(props.environment);
  const statusTraceId = enabled ? props.environment.connectionErrorTraceId : null;
  const hasConnectionFailure = enabled && props.environment.connectionError !== null;
  const freeze = enabled
    ? hostFreezeNotice(props.environment.environmentLabel, serverConfig?.lastEventLoopStall)
    : null;
  const isRetrying =
    enabled &&
    (props.environment.connectionState === "connecting" ||
      props.environment.connectionState === "reconnecting");
  const handleSave = async () => {
    const result = await props.onUpdate(props.environment.environmentId, {
      label: label.trim(),
      displayUrl: url.trim(),
    });
    if (AsyncResult.isSuccess(result)) {
      props.onToggle();
      return;
    }
    const error = Cause.squash(result.cause);
    Dialog.alert(
      "Could not update environment",
      error instanceof Error ? error.message : "The environment could not be updated.",
    );
  };

  return (
    <Animated.View layout={LinearTransition.duration(250)} className="bg-grouped-card">
      <View className="flex-row items-center gap-3 px-4 py-3.5">
        <Pressable
          className="min-w-0 flex-1 gap-0.5 active:opacity-70"
          accessibilityRole="button"
          accessibilityLabel={
            props.opensDetails
              ? `Manage ${props.environment.environmentLabel}`
              : `${props.expanded ? "Collapse" : "Expand"} details for ${props.environment.environmentLabel}`
          }
          onPress={props.onToggle}
        >
          <View className="flex-row items-center gap-1.5">
            <ConnectionStatusDot
              state={enabled || unsupported ? props.environment.connectionState : "available"}
              pulse={isRetrying}
              size={8}
            />
            <EnvironmentMachineSymbol
              kind={resolveEnvironmentMachineKind(serverConfig)}
              size={14}
              tintColorClassName="accent-foreground-muted"
            />
            <Text
              className="min-w-0 flex-shrink text-base font-weave-bold leading-snug text-foreground"
              numberOfLines={1}
            >
              {props.environment.environmentLabel}
            </Text>
            {accent ? <EnvironmentAccentDot accent={accent} /> : null}
          </View>
          {props.environment.displayUrl.trim() ? (
            <Text className="text-xs text-foreground-muted" numberOfLines={1}>
              {props.environment.displayUrl}
            </Text>
          ) : null}
          {diagnosis ? (
            <>
              <Text className="text-xs text-danger-foreground">{diagnosis.headline}</Text>
              {retryLabel === null ? null : (
                <Text className="text-xs text-foreground-muted">{retryLabel}</Text>
              )}
            </>
          ) : statusLabel ? (
            <Text
              className={cn(
                "text-xs",
                hasConnectionFailure ? "text-danger-foreground" : "text-foreground-muted",
              )}
              numberOfLines={props.expanded ? undefined : 1}
              selectable={props.expanded}
            >
              {statusLabel}
              {statusTraceId ? (
                <ConnectionTraceId
                  traceId={statusTraceId}
                  tone={hasConnectionFailure ? "danger" : "muted"}
                  activation="longPress"
                />
              ) : null}
            </Text>
          ) : null}
          {freeze ? (
            <Text
              className="text-xs text-warning-foreground"
              numberOfLines={props.expanded ? undefined : 1}
            >
              {`${freeze.title}. ${freeze.description}`}
            </Text>
          ) : null}
        </Pressable>

        <ThemedSwitch
          accessibilityLabel={`Enable ${props.environment.environmentLabel}`}
          style={{ alignSelf: "center" }}
          disabled={unsupported && !canRetry}
          onValueChange={(next) => props.onSetEnabled(props.environment.environmentId, next)}
          value={enabled}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            props.opensDetails
              ? `Manage ${props.environment.environmentLabel}`
              : `${props.expanded ? "Collapse" : "Expand"} details for ${props.environment.environmentLabel}`
          }
          onPress={props.onToggle}
          style={{
            minWidth: 44,
            minHeight: 44,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <SymbolView
            name={props.opensDetails ? "chevron.right" : "chevron.down"}
            size={12}
            tintColorClassName="accent-icon-subtle"
            type="monochrome"
            style={{ transform: [{ rotate: props.expanded ? "180deg" : "0deg" }] }}
          />
        </Pressable>
      </View>

      {needsPairing ? (
        <View className="flex-row flex-wrap gap-2 px-4 pb-3.5">
          <Button label="Pair again" tone="secondary" size="compact" onPress={pairAgain} />
          {props.environment.connectionState === "access-removed" ? (
            <DeleteSavedDataButton
              environmentId={props.environment.environmentId}
              label={props.environment.environmentLabel}
            />
          ) : null}
        </View>
      ) : null}

      {props.expanded ? (
        <Animated.View
          entering={FadeIn.duration(200)}
          exiting={FadeOut.duration(150)}
          className="gap-3 px-4 pb-4"
        >
          {diagnosis ? (
            <ConnectionDiagnosisDetails
              hostLabel={props.environment.environmentLabel}
              diagnosis={diagnosis}
            />
          ) : null}
          {proofSentences.map((sentence) => (
            <Text key={sentence} className="text-xs text-foreground-muted">
              {sentence}
            </Text>
          ))}
          <ConnectionFormField
            label="Label"
            autoCapitalize="words"
            autoCorrect={false}
            placeholder="My MacBook"
            value={label}
            onChangeText={setLabel}
          />

          <ConnectionFormField
            label="URL"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder="192.168.1.100:8080"
            value={url}
            onChangeText={setUrl}
          />

          {Platform.OS === "android" ? (
            <View className="flex-row items-center justify-end gap-2">
              <View className="flex-1">
                <Button
                  label="Save"
                  tone="primary"
                  fullWidth
                  onPress={() => {
                    void handleSave();
                  }}
                />
              </View>
              <IconButton
                accessibilityLabel="Reconnect environment"
                icon="arrow.clockwise"
                variant="tonal"
                disabled={!enabled}
                onPress={() => props.onReconnect(props.environment.environmentId)}
              />
              <IconButton
                accessibilityLabel="Remove environment"
                icon="trash"
                variant="danger"
                onPress={() => props.onRemove(props.environment.environmentId)}
              />
            </View>
          ) : (
            <View className="flex-row justify-end gap-2">
              <Pressable
                className="min-h-[42px] flex-1 flex-row items-center justify-center gap-1.5 rounded-[14px] bg-primary px-3.5 py-2.5 active:opacity-70"
                onPress={handleSave}
              >
                <SymbolView
                  name="checkmark"
                  size={13}
                  tintColorClassName="accent-primary-foreground"
                  type="monochrome"
                />
                <Text className="text-xs font-weave-bold tracking-[0.8px] uppercase text-primary-foreground">
                  Save
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Reconnect environment"
                accessibilityState={{ disabled: !enabled }}
                className="h-[42px] w-[42px] items-center justify-center rounded-[14px] border border-input-border bg-input active:opacity-70 disabled:opacity-40"
                disabled={!enabled}
                onPress={() => props.onReconnect(props.environment.environmentId)}
              >
                <SymbolView
                  name="arrow.clockwise"
                  size={14}
                  tintColorClassName="accent-icon-subtle"
                  type="monochrome"
                />
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Remove environment"
                className="h-[42px] w-[42px] items-center justify-center rounded-[14px] border border-danger-border bg-danger active:opacity-70"
                onPress={() => props.onRemove(props.environment.environmentId)}
              >
                <SymbolView
                  name="trash"
                  size={14}
                  tintColorClassName="accent-danger-foreground"
                  type="monochrome"
                />
              </Pressable>
            </View>
          )}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}
