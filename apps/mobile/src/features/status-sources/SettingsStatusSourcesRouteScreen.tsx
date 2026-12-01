import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  resolveEnvironmentMachineKind,
  type EnvironmentId,
  type StatusItem,
  type StatusSource,
} from "@t3tools/contracts";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useDeadlinePassed, useNowMinuteMs } from "../../lib/clock";
import { useEnvironmentsWithScope } from "../../state/session";
import {
  deleteStatusSource,
  statusSourceAddPermissions,
  statusSourcesForEnvironments,
  upsertStatusSource,
} from "../../state/status-sources";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  useSettingsEnvironmentFilter,
  type SettingsTarget,
} from "../settings/settings-environment-filter";
import { StatusSourceAddSheet, type StatusSourceDestination } from "./StatusSourceAddSheet";
import { StatusSourceEditSheet } from "./StatusSourceEditSheet";
import { useStatusSourceRemoval } from "./useStatusSourceRemoval";
import {
  findEditableStatusSource,
  isStatusEnvironmentReadable,
  isStatusSourceEditable,
  isStatusItemDisabled,
  statusEnvironmentResult,
  statusItemPresentation,
  statusScreenView,
  statusSourceStateText,
  statusStatePresentation,
  type StatusEnvironmentGroup,
} from "./statusSources.logic";

const CONFIGURE_HINT =
  "Add checks in Settings › Status sources in the web or desktop app. They appear here once a server runs them.";
const ADD_HINT =
  "Add an HTTP health or Wing status check here. Add command and webhook checks in the web or desktop app.";

export function SettingsStatusSourcesRouteScreen() {
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const permitted = useEnvironmentsWithScope(selectedTargets, AuthOrchestrationReadScope);
  const environments = selectedTargets.map((target) => ({
    environmentId: target.environmentId,
    label: target.label,
    supported: target.serverConfig.environment.capabilities.statusSources === true,
    permitted: permitted.has(target.environmentId),
  }));
  const readableIds = environments
    .filter(isStatusEnvironmentReadable)
    .map((environment) => environment.environmentId);
  const results = useAtomValue(statusSourcesForEnvironments(readableIds.join("\n")));
  const addable = useAtomValue(statusSourceAddPermissions(readableIds.join("\n")));
  const destinations: ReadonlyArray<StatusSourceDestination> = selectedTargets
    .filter((target) => addable.has(target.environmentId))
    .map((target) => ({
      environmentId: target.environmentId,
      label: target.label,
      machineKind: resolveEnvironmentMachineKind(target.serverConfig),
      sharing: target.serverConfig.environment.capabilities.statusSourceSharing === true,
    }));
  const [adding, setAdding] = useState(false);
  const view = statusScreenView(environments, results.map(statusEnvironmentResult));
  const targetsById = new Map(selectedTargets.map((target) => [target.environmentId, target]));
  const [editing, setEditing] = useState<StatusSourceEditTarget | null>(null);
  const editedSource =
    editing && view.kind === "groups"
      ? findEditableStatusSource(view.groups, editing.environmentId, editing.source.config.id)
      : null;

  return (
    <SettingsScreen
      title="Status"
      actions={[
        {
          accessibilityLabel: "Add status check",
          icon: "plus",
          disabled: destinations.length === 0,
          onPress: () => setAdding(true),
        },
      ]}
      menus={[environmentMenu]}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {view.kind === "no-environments" ? (
          <EmptyState
            title="No environment connected"
            detail="Connect an environment to see the health of its status checks."
          />
        ) : view.kind === "unsupported" ? (
          <EmptyState
            title="Status checks unavailable"
            detail="The connected servers don't run status checks. Update them to a version with status sources."
          />
        ) : view.kind === "no-access" ? (
          <EmptyState
            title="Status checks unavailable"
            detail="This device isn't allowed to read status on the connected servers."
          />
        ) : view.kind === "no-sources" ? (
          destinations.length > 0 ? (
            <EmptyState
              title="No status checks yet"
              detail={ADD_HINT}
              actionLabel="Add status check"
              onAction={() => setAdding(true)}
            />
          ) : (
            <EmptyState title="No status checks yet" detail={CONFIGURE_HINT} />
          )
        ) : (
          view.groups.map((group) => (
            <EnvironmentStatusSection
              key={group.environmentId}
              group={group}
              target={
                view.showEnvironmentHeaders ? targetsById.get(group.environmentId) : undefined
              }
              onEdit={(source) => setEditing({ environmentId: group.environmentId, source })}
            />
          ))
        )}
      </ScrollView>
      {editing ? (
        <StatusSourceEditSheet
          key={`${editing.environmentId}\n${editing.source.config.id}`}
          environmentId={editing.environmentId}
          source={editedSource}
          initialSource={editing.source}
          // Only this sheet's target is cleared, in case a late close follows another opening.
          onClose={() => setEditing((current) => (current === editing ? null : current))}
        />
      ) : null}
      {adding ? (
        <StatusSourceAddSheet destinations={destinations} onClose={() => setAdding(false)} />
      ) : null}
    </SettingsScreen>
  );
}

interface StatusSourceEditTarget {
  readonly environmentId: EnvironmentId;
  /** The row as it was when Edit was pressed; the sheet reads the live row by its ID. */
  readonly source: StatusSource;
}

function EnvironmentStatusSection(props: {
  readonly group: StatusEnvironmentGroup;
  /** Set when the page shows more than one environment, to head its checks. */
  readonly target: SettingsTarget | undefined;
  readonly onEdit: (source: StatusSource) => void;
}) {
  const { group, target } = props;
  return (
    <SettingsSection
      title={target ? group.label : undefined}
      titleIcon={
        target ? (
          <EnvironmentMachineSymbol
            kind={resolveEnvironmentMachineKind(target.serverConfig)}
            size={16}
            tintColorClassName={
              Platform.OS === "android" ? "accent-primary" : "accent-foreground-muted"
            }
          />
        ) : undefined
      }
    >
      {group.result.kind === "loading" ? (
        <Text className="p-4 text-base text-foreground-muted">Loading checks…</Text>
      ) : group.result.kind === "failed" ? (
        <Text accessibilityRole="alert" className="p-4 text-base text-danger-foreground">
          {group.result.message}
        </Text>
      ) : group.result.sources.length === 0 ? (
        <Text className="p-4 text-base text-foreground-muted">
          No status checks on this server.
        </Text>
      ) : (
        group.result.sources.map((source, index) => (
          <StatusSourceRow
            key={source.config.id}
            environmentId={group.environmentId}
            environmentLabel={group.label}
            source={source}
            first={index === 0}
            onEdit={() => props.onEdit(source)}
          />
        ))
      )}
    </SettingsSection>
  );
}

function StatusSourceRow(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly source: StatusSource;
  readonly first: boolean;
  readonly onEdit: () => void;
}) {
  const { source } = props;
  const [expanded, setExpanded] = useState(false);
  const canEdit = useAtomValue(
    upsertStatusSource.permissionAtom(props.environmentId, { kind: source.config.kind }),
  );
  const canRemove = useAtomValue(deleteStatusSource.permissionAtom(props.environmentId));
  const { removing, confirmRemove } = useStatusSourceRemoval(
    props.environmentId,
    props.environmentLabel,
    source,
  );
  const owned = isStatusSourceEditable(source);
  const state = statusStatePresentation(source.latest.state);
  const stateText = statusSourceStateText(source, useNowMinuteMs());
  const snoozeEndsAt =
    source.config.snoozedUntil === null ? null : Date.parse(source.config.snoozedUntil);
  const snoozeEnded = useDeadlinePassed(snoozeEndsAt);
  const snoozedUntil = snoozeEnded ? null : source.config.snoozedUntil;
  const origin = source.origin ? `From ${source.origin.label}` : null;
  const summary = source.latest.summary;
  return (
    <View className={props.first ? "" : "border-t border-border-subtle"}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={source.config.name}
        // Expanded, the summary is its own text below, so it is read once.
        accessibilityValue={{
          text: [stateText, origin, expanded ? null : summary].filter(Boolean).join(", "),
        }}
        accessibilityHint={expanded ? "Hides details" : "Shows details"}
        onPress={() => setExpanded(!expanded)}
        className={`flex-row items-start gap-3 px-4 pt-3 active:opacity-70 ${expanded ? "pb-0.5" : "pb-3"}`}
      >
        <View className="pt-0.5">
          <SymbolView
            name={state.symbol}
            size={18}
            tintColorClassName={state.tintColorClassName}
            type="monochrome"
          />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text
            textRole="body"
            className="text-foreground"
            numberOfLines={expanded ? undefined : 1}
          >
            {source.config.name}
          </Text>
          <Text className={`text-sm ${state.textClassName}`} numberOfLines={1}>
            {stateText}
            {origin ? (
              <Text className="text-sm text-foreground-muted">{` · ${origin}`}</Text>
            ) : null}
          </Text>
          {summary && !expanded ? (
            <Text className="text-sm text-foreground-muted" numberOfLines={1}>
              {summary}
            </Text>
          ) : null}
        </View>
        <View className="pt-1">
          <SymbolView
            name={expanded ? "chevron.down" : "chevron.right"}
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
          />
        </View>
      </Pressable>
      {expanded ? (
        <View className="gap-3 pb-3 pl-[46px] pr-4">
          {summary ? (
            <Text selectable className="text-sm text-foreground-muted">
              {summary}
            </Text>
          ) : null}
          {source.latest.items.length > 0 ? (
            <View className="gap-2">
              {source.latest.items.map((item) => (
                <StatusCheckRow key={item.name} item={item} />
              ))}
            </View>
          ) : null}
          {source.lastTransition ? (
            <Text selectable className="text-sm text-foreground-muted">
              {`Changed from ${statusStatePresentation(source.lastTransition.from).label} to ${statusStatePresentation(source.lastTransition.to).label} on ${new Date(source.lastTransition.at).toLocaleString()}`}
            </Text>
          ) : null}
          {snoozedUntil ? (
            <Text className="text-sm text-foreground-muted">
              {`Notifications snoozed until ${new Date(snoozedUntil).toLocaleString()}`}
            </Text>
          ) : null}
          {owned && (canEdit || canRemove) ? (
            <View className="flex-row flex-wrap gap-2">
              {canEdit ? (
                <Button
                  label="Edit"
                  icon="square.and.pencil"
                  size="compact"
                  disabled={removing}
                  accessibilityHint={`Edits the name and timing of ${source.config.name}`}
                  onPress={props.onEdit}
                />
              ) : null}
              {canRemove ? (
                <Button
                  label={removing ? "Removing…" : "Remove"}
                  icon="trash"
                  tone="danger"
                  size="compact"
                  loading={removing}
                  disabled={removing}
                  accessibilityHint={`Asks before removing ${source.config.name} from ${props.environmentLabel}`}
                  onPress={confirmRemove}
                />
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function StatusCheckRow(props: { readonly item: StatusItem }) {
  const state = statusItemPresentation(props.item);
  // A disabled check's detail only repeats its label.
  const detail = isStatusItemDisabled(props.item) ? undefined : props.item.detail;
  return (
    <View
      accessible
      accessibilityLabel={`${props.item.name}, ${state.label}${detail ? `: ${detail}` : ""}`}
      className="flex-row items-start gap-2"
    >
      <View className="pt-0.5">
        <SymbolView
          name={state.symbol}
          size={14}
          tintColorClassName={state.tintColorClassName}
          type="monochrome"
        />
      </View>
      <View className="min-w-0 flex-1">
        <Text className="text-sm text-foreground">
          {props.item.name}
          {isStatusItemDisabled(props.item) ? (
            <Text className="text-sm text-foreground-muted"> · {state.label}</Text>
          ) : null}
        </Text>
        {detail ? (
          <Text selectable className="text-sm text-foreground-muted">
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
