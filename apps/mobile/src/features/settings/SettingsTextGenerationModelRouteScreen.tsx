import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { AuthSettingsWriteScope } from "@weave/contracts";
import { useRef, useState } from "react";
import { Platform, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { cn } from "../../lib/cn";
import { groupByProvider } from "../../lib/modelOptions";
import { appAtomRegistry } from "../../state/atom-registry";
import { providerWorkspaceSnapshotRefresh } from "../../state/provider-workspace-snapshot-refresh";
import { environmentServerConfigsAtom } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { SettingsRow } from "./components/SettingsRow";
import { PullRequestSearchSheet } from "../pull-requests/PullRequestSearchSheet";
import { managedSettingReason, type ScopedMobileSettingsTarget } from "./settings-scoped-server";
import {
  planTextGenerationModelSave,
  TEXT_GENERATION_MODEL_KEYS,
  textGenerationModelChoices,
  textGenerationModelState,
  textGenerationModelValue,
  textGenerationWorkspaceScans,
  type TextGenerationModelPick,
} from "./text-generation-model";
import { useScopedSettingsTargets } from "./useScopedSettingsTargets";
import { useSettingsWriter } from "./useSettingsWriter";

const SAME_AS_THREAD_LABEL = "Same as the thread";

function CheckoutModelCatalogScan(props: Parameters<typeof providerWorkspaceSnapshotRefresh>[0]) {
  useAtomMount(providerWorkspaceSnapshotRefresh(props));
  return null;
}

type Item =
  | { readonly kind: "header"; readonly key: string; readonly label: string }
  | {
      readonly kind: "row";
      readonly key: string;
      readonly label: string;
      readonly description?: string;
      readonly selected: boolean;
      readonly pick: TextGenerationModelPick | null;
      readonly first: boolean;
      readonly last: boolean;
    };

/** The Threads page row that shows the text generation model and opens its picker. */
export function TextGenerationModelRow(props: {
  readonly targets: readonly ScopedMobileSettingsTarget[];
  readonly targetsKey: string;
  readonly disabled: boolean;
}) {
  const navigation = useNavigation();
  const catalog = useAtomValue(environmentServerConfigsAtom);
  const state = textGenerationModelState(
    props.targets,
    textGenerationModelChoices(props.targets, catalog),
    catalog,
  );
  return (
    <SettingsRow
      icon="text.alignleft"
      label="Model"
      value={textGenerationModelValue(state)}
      disabled={props.disabled}
      onPress={() =>
        navigation.navigate("SettingsTextGenerationModel", { targetsKey: props.targetsKey })
      }
    />
  );
}

/** Picks the model that writes thread titles and other text for the Settings filter's targets. */
export function SettingsTextGenerationModelRouteScreen({
  route,
}: StaticScreenProps<{ readonly targetsKey: string }>) {
  const navigation = useNavigation();
  const { targets, canWriteSettings, readCurrentScope } = useScopedSettingsTargets();
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const writeInFlight = useRef(false);
  const writeSettings = useSettingsWriter();
  const catalog = useAtomValue(environmentServerConfigsAtom);
  const choices = textGenerationModelChoices(targets, catalog);
  const state = textGenerationModelState(targets, choices, catalog);
  const managed = managedSettingReason(targets, ...TEXT_GENERATION_MODEL_KEYS);
  const disabled = saving || !canWriteSettings || managed !== undefined;
  const checkoutScans = textGenerationWorkspaceScans(targets, catalog);
  const awaitingCheckoutModels = checkoutScans.some((scan) => !scan.ready);
  const needle = query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(needle);

  const save = (pick: TextGenerationModelPick) => {
    if (disabled || writeInFlight.current || !navigation.isFocused()) return;
    const liveCatalog = appAtomRegistry.get(environmentServerConfigsAtom);
    const { targets: currentTargets, targetsKey, projectSelected } = readCurrentScope();
    const plan = planTextGenerationModelSave({
      targets: currentTargets,
      catalog: liveCatalog,
      openedTargetsKey: route.params.targetsKey,
      targetsKey,
      projectSelected,
      pick,
      canWrite: (environmentId) => readEnvironmentScope(environmentId, AuthSettingsWriteScope),
    });
    if ("error" in plan) {
      Dialog.alert("Text generation model not saved", plan.error);
      return;
    }
    writeInFlight.current = true;
    setSaving(true);
    void writeSettings(currentTargets, plan.writes).then((saved) => {
      writeInFlight.current = false;
      setSaving(false);
      if (saved && navigation.isFocused()) navigation.goBack();
    });
  };

  const items: Item[] = [];
  if (matches(SAME_AS_THREAD_LABEL)) {
    items.push({
      kind: "row",
      key: "thread",
      label: SAME_AS_THREAD_LABEL,
      description: "Each thread's own model writes its text.",
      selected: state.kind === "thread",
      pick: { kind: "thread" },
      first: true,
      last: true,
    });
  }
  // A saved model no target can run stays visible so the row never claims another value.
  if (state.kind === "model" && state.available === false && matches(state.label)) {
    items.push(
      { kind: "header", key: "saved-header", label: "Saved" },
      {
        kind: "row",
        key: "saved",
        label: state.label,
        description: "Unavailable on a selected target. Choose another model.",
        selected: true,
        pick: null,
        first: true,
        last: true,
      },
    );
  }
  for (const group of groupByProvider(choices)) {
    const models = group.models.filter((option) =>
      matches(
        `${option.label} ${option.shortName ?? ""} ${option.subtitle} ${group.providerLabel}`,
      ),
    );
    if (models.length === 0) continue;
    items.push({ kind: "header", key: `header:${group.providerKey}`, label: group.providerLabel });
    models.forEach((option, index) => {
      items.push({
        kind: "row",
        key: option.key,
        label: option.label,
        ...(option.subtitle ? { description: option.subtitle } : {}),
        selected:
          state.kind === "model" &&
          state.selection.instanceId === option.selection.instanceId &&
          state.selection.model === option.selection.model,
        pick: { kind: "model", option },
        first: index === 0,
        last: index === models.length - 1,
      });
    });
  }

  const notes = [
    managed,
    canWriteSettings ? null : "This connection can’t change settings on every selected target.",
    state.kind === "mixed" ? "The selected targets use different models." : null,
    awaitingCheckoutModels
      ? "OpenCode models appear after the selected checkouts finish discovery."
      : choices.length === 0
        ? "No installed provider can write text on every selected target."
        : null,
    targets.length > 1 ? "Only models every selected target can run are listed." : null,
    "Text generators from Providers can be chosen on web or desktop.",
  ].filter((note): note is string => Boolean(note));

  return (
    <>
      {canWriteSettings && managed === undefined
        ? checkoutScans.map(({ environmentId, instanceId, cwd }) => (
            <CheckoutModelCatalogScan
              key={JSON.stringify([environmentId, instanceId, cwd])}
              environmentId={environmentId}
              instanceId={instanceId}
              cwd={cwd}
            />
          ))
        : null}
      <PullRequestSearchSheet
        title="Text generation model"
        placeholder="Find a model"
        closeAccessibilityLabel="Close text generation model"
        clearAccessibilityLabel="Clear model search"
        query={query}
        onQueryChange={setQuery}
      >
        {({ paddingBottom }) => (
          <LegendList
            renderScrollComponent={NativeScrollView}
            data={items}
            keyExtractor={(item) => item.key}
            getItemType={(item) => item.kind}
            extraData={{ disabled, count: items.length }}
            estimatedItemSize={56}
            recycleItems
            className="flex-1"
            contentInsetAdjustmentBehavior="automatic"
            automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
            keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom }}
            ListHeaderComponent={
              <Text className="pb-3 text-xs text-foreground-muted">{notes.join(" ")}</Text>
            }
            renderItem={({ item }) =>
              item.kind === "header" ? (
                <Text className="px-4 pb-2 pt-5 text-sm font-weave-medium text-foreground-muted">
                  {item.label}
                </Text>
              ) : (
                <View
                  className={cn(
                    "overflow-hidden",
                    item.first && "rounded-t-2xl",
                    item.last && "rounded-b-2xl",
                  )}
                >
                  <ListChoiceRow
                    label={item.label}
                    {...(item.description ? { description: item.description } : {})}
                    selected={item.selected}
                    separated={!item.first}
                    disabled={disabled || item.pick === null}
                    onPress={() => {
                      if (item.pick) save(item.pick);
                    }}
                  />
                </View>
              )
            }
            ListEmptyComponent={
              <EmptyState
                title="No models match"
                detail="Try another model or provider name."
                variant="plain"
              />
            }
          />
        )}
      </PullRequestSearchSheet>
    </>
  );
}
