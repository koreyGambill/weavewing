import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { StaticScreenProps } from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  EnvironmentId,
  type AuthSessionState,
  type ServerSettingsPatch,
  type UsageModelPriceOverride,
} from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext, useRef, useState, type ReactElement } from "react";
import { TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { environmentLabelsAtom } from "../../state/environment-labels";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  describeUsagePrice,
  planUsagePriceRemoval,
  planUsagePriceSave,
  readUsagePriceEnvironment,
  usagePriceDraft,
  usagePriceAlias,
  usagePriceEditBlock,
  usagePriceEnvironmentId,
  USAGE_PRICE_FIELDS,
  type UsagePriceDraft,
} from "./usagePriceOverrides";

type UsagePricesScreenProps = StaticScreenProps<
  | {
      /** Starts on this environment when it is still present. */
      environmentId?: string | null;
      /** Opens the editor on this model. */
      model?: string;
    }
  | undefined
>;

const NO_SESSION_ATOM = Atom.make(AsyncResult.initial<AuthSessionState>()).pipe(
  Atom.withLabel("mobile-usage-prices:no-session"),
);

interface Editor {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  /** The model's price when the form opened; null while adding a new price. */
  readonly base: { readonly model: string; readonly price: UsageModelPriceOverride } | null;
  readonly draft: UsagePriceDraft;
}

function editorFor(
  environmentId: EnvironmentId,
  environmentLabel: string,
  model: string,
  prices: Readonly<Record<string, UsageModelPriceOverride>> | undefined,
): Editor {
  const price = prices && Object.hasOwn(prices, model) ? prices[model] : undefined;
  return {
    environmentId,
    environmentLabel,
    base: price === undefined ? null : { model, price },
    draft: usagePriceDraft(model, price),
  };
}

export function UsagePricesScreen({ route }: UsagePricesScreenProps) {
  const insets = useSafeAreaInsets();
  const registry = useContext(RegistryContext);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const labels = useAtomValue(environmentLabelsAtom);
  const labelOf = (id: EnvironmentId) =>
    labels.get(id) ?? presentations.get(id)?.entry.target.label ?? "Selected environment";
  const environmentIds = [...presentations.keys()];
  const requestedId = route.params?.environmentId;
  const initialModel = route.params?.model?.trim();
  const [chosenId, setChosenId] = useState<EnvironmentId | null>(() =>
    requestedId ? EnvironmentId.make(requestedId) : null,
  );
  const initialId = usagePriceEnvironmentId(environmentIds, chosenId, null);
  const [editor, setEditor] = useState<Editor | null>(() => {
    if (!initialModel || initialId === null) return null;
    const host = presentations.get(initialId);
    return editorFor(
      initialId,
      labelOf(initialId),
      initialModel,
      host?.serverConfig?.settings.usagePriceOverrides,
    );
  });
  const [prefill, setPrefill] = useState(initialId === null ? initialModel : undefined);
  const environmentId = usagePriceEnvironmentId(environmentIds, chosenId, editor);
  const presentation = environmentId === null ? undefined : presentations.get(environmentId);
  const session = useAtomValue(
    environmentId === null ? NO_SESSION_ATOM : environmentSession.sessionStateAtom(environmentId),
  );
  const environment =
    environmentId === null || presentation === undefined
      ? null
      : readUsagePriceEnvironment(labelOf(environmentId), presentation, session);
  const blocked = environment === null ? null : usagePriceEditBlock(environment);
  const prices = environment?.settings?.usagePriceOverrides;
  const aliases = environment?.settings?.usageModelAliases;

  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "usage price update",
    reportFailure: false,
  });

  const openEditor = (next: Editor | null) => {
    setEditor(next);
    setError(null);
  };

  /** The environment as it is now, not as it was when this render ran. */
  function currentEnvironment(environmentId: EnvironmentId) {
    const latest = registry.get(environmentPresentations.presentationsAtom).get(environmentId);
    if (latest === undefined) return null;
    return readUsagePriceEnvironment(
      labelOf(environmentId),
      latest,
      registry.get(environmentSession.sessionStateAtom(environmentId)),
    );
  }

  async function write(environmentId: EnvironmentId, patch: ServerSettingsPatch) {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    const result = await updateSettings({ environmentId, input: { patch } });
    pendingRef.current = false;
    setPending(false);
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : "Could not save the price. Try again.");
    }
    return false;
  }

  function save() {
    if (editor === null || pendingRef.current) return;
    const { environmentId } = editor;
    const current = currentEnvironment(environmentId);
    if (current === null) {
      setError("This environment is no longer available.");
      return;
    }
    const plan = planUsagePriceSave({
      environment: current,
      draft: editor.draft,
      base: editor.base,
    });
    if ("error" in plan) {
      setError(plan.error);
      return;
    }
    if (plan.patch === null) {
      openEditor(null);
      return;
    }
    void write(environmentId, plan.patch).then((saved) => {
      if (saved) openEditor(null);
    });
  }

  function remove() {
    if (!editor?.base || pendingRef.current) return;
    const { model, price } = editor.base;
    const { environmentId } = editor;
    Dialog.confirm({
      title: `Remove ${model}'s price?`,
      message: "Usage goes back to the built-in rate for this model, if it has one.",
      confirmText: "Remove",
      destructive: true,
      onConfirm: () => {
        const current = currentEnvironment(environmentId);
        if (current === null) {
          setError("This environment is no longer available.");
          return;
        }
        const plan = planUsagePriceRemoval({ environment: current, model, price });
        if ("error" in plan) {
          setError(plan.error);
          return;
        }
        if (plan.patch === null) {
          openEditor(null);
          return;
        }
        void write(environmentId, plan.patch).then((saved) => {
          if (saved) openEditor(null);
        });
      },
    });
  }

  const mappedModels = new Map(
    Object.keys(aliases ?? {})
      .sort()
      .flatMap((model) => {
        const mapped = usagePriceAlias(aliases, model);
        return mapped === undefined ? [] : [[model, mapped] as const];
      }),
  );
  const customModels = Object.keys(prices ?? {})
    .filter((model) => !mappedModels.has(model))
    .sort();
  const editedModel = editor?.base?.model ?? editor?.draft.model.trim() ?? "";
  const formBlock =
    environment === null
      ? "This environment is no longer available."
      : usagePriceEditBlock(environment, editedModel);

  return (
    <SettingsScreen title="Model prices">
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {environmentIds.length === 0 && editor === null && environmentId === null ? (
          <Text className="py-16 text-center text-base text-foreground-muted">
            Connect an environment to set model prices.
          </Text>
        ) : null}
        {editor === null &&
        (environmentIds.length > 1 ||
          (environmentId !== null && environment === null && environmentIds.length > 0)) ? (
          <SettingsSection title="Environment">
            {environmentIds.map((id, index) => (
              <ListChoiceRow
                key={id}
                label={labelOf(id)}
                selected={id === environmentId}
                separated={index > 0}
                onPress={() => {
                  setChosenId(id);
                  if (prefill) {
                    const host = presentations.get(id)!;
                    openEditor(
                      editorFor(
                        id,
                        labelOf(id),
                        prefill,
                        host.serverConfig?.settings.usagePriceOverrides,
                      ),
                    );
                    setPrefill(undefined);
                  } else {
                    setError(null);
                  }
                }}
              />
            ))}
          </SettingsSection>
        ) : null}
        {editor !== null ? (
          <PriceForm
            editor={editor}
            blocked={formBlock}
            modelDisabled={environment === null || blocked !== null}
            error={error}
            pending={pending}
            onChange={(draft) => setEditor({ ...editor, draft })}
            onCancel={() => openEditor(null)}
            onSave={save}
            onRemove={remove}
          />
        ) : environment === null || environmentId === null ? (
          environmentId !== null || environmentIds.length > 1 ? (
            <Text className="text-base text-foreground-muted">
              {environmentId !== null
                ? "This environment is unavailable. Reconnect it or choose another environment."
                : "Choose the environment whose prices you want to change."}
            </Text>
          ) : null
        ) : (
          <SettingsSection
            title={`Prices on ${environment.label}`}
            footer="Dollars per million tokens. A custom price replaces the built-in rate for that model in Usage."
          >
            {separated([
              blocked !== null ? (
                <Text
                  key="blocked"
                  accessibilityLiveRegion="polite"
                  textRole="footnote"
                  className="px-4 py-3 text-foreground-muted"
                >
                  {blocked}
                </Text>
              ) : null,
              ...customModels.map((model) => {
                const reason = usagePriceEditBlock(environment, model);
                const rate = describeUsagePrice(prices![model]!);
                return (
                  <ListActionRow
                    key={`price:${model}`}
                    label={model}
                    description={
                      reason === null || reason === blocked ? rate : `${rate}. ${reason}`
                    }
                    disabled={reason !== null}
                    onPress={() =>
                      openEditor(editorFor(environmentId, environment.label, model, prices))
                    }
                  />
                );
              }),
              ...Array.from(mappedModels, ([model, mapped]) => (
                <View key={`mapped:${model}`} accessible>
                  <ListRowLayout
                    label={model}
                    description={
                      prices && Object.hasOwn(prices, model)
                        ? `Uses ${mapped}'s price. Stored override is unused: ${describeUsagePrice(prices[model]!)}.`
                        : `Uses ${mapped}'s price. Change mappings on web or desktop.`
                    }
                  />
                </View>
              )),
              environment.settings !== null &&
              customModels.length === 0 &&
              mappedModels.size === 0 ? (
                <Text key="empty" textRole="footnote" className="px-4 py-3 text-foreground-muted">
                  No custom prices yet. Usage prices models with its built-in rates.
                </Text>
              ) : null,
              <ListActionRow
                key="add"
                icon="plus"
                label="Add a model price"
                disabled={blocked !== null}
                onPress={() => {
                  openEditor(editorFor(environmentId, environment.label, prefill ?? "", prices));
                  setPrefill(undefined);
                }}
              />,
            ])}
          </SettingsSection>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function PriceForm(props: {
  readonly editor: Editor;
  readonly blocked: string | null;
  readonly modelDisabled: boolean;
  readonly error: string | null;
  readonly pending: boolean;
  readonly onChange: (draft: UsagePriceDraft) => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
  readonly onRemove: () => void;
}) {
  const { editor, pending } = props;
  const disabled = pending || props.blocked !== null;
  const title =
    editor.base === null
      ? `New price on ${editor.environmentLabel}`
      : `${editor.base.model} on ${editor.environmentLabel}`;
  return (
    <SettingsSection title={title} footer="Dollars per million tokens. 0 means free.">
      {separated([
        props.blocked !== null ? (
          <Text
            key="blocked"
            accessibilityLiveRegion="polite"
            textRole="footnote"
            className="px-4 py-3 text-foreground-muted"
          >
            {props.blocked}
          </Text>
        ) : null,
        editor.base === null ? (
          <PriceField
            key="model"
            label="Model ID"
            placeholder="As shown under By model"
            value={editor.draft.model}
            disabled={pending || props.modelDisabled}
            onChange={(model) => props.onChange({ ...editor.draft, model })}
          />
        ) : null,
        ...USAGE_PRICE_FIELDS.map((field) => (
          <PriceField
            key={field.key}
            label={field.label}
            accessibilityLabel={`${field.label} price, dollars per million tokens${field.optional ? ", optional" : ""}`}
            placeholder={field.optional ? "Blank uses the input rate" : "0.00"}
            keyboardType="decimal-pad"
            value={editor.draft[field.key]}
            disabled={disabled}
            onChange={(value) => props.onChange({ ...editor.draft, [field.key]: value })}
          />
        )),
        props.error ? (
          <Text key="error" accessibilityRole="alert" className="px-4 py-3 text-danger-foreground">
            {props.error}
          </Text>
        ) : null,
        <View key="actions" className="flex-row flex-wrap items-center gap-2 px-4 py-3">
          {editor.base !== null ? (
            <ControlPill
              variant="pill"
              label="Remove price"
              disabled={disabled}
              onPress={props.onRemove}
            />
          ) : null}
          <View className="flex-1 flex-row justify-end gap-2">
            <ControlPill
              variant="pill"
              label="Cancel"
              disabled={pending}
              onPress={props.onCancel}
            />
            <ControlPill
              variant="primary"
              label="Save"
              disabled={disabled}
              onPress={props.onSave}
            />
          </View>
        </View>,
      ])}
    </SettingsSection>
  );
}

/** Draws a divider above every row but the first. */
function separated(rows: readonly (ReactElement | null)[]) {
  return rows
    .filter((row): row is ReactElement => row !== null)
    .map((row, index) =>
      index === 0 ? (
        row
      ) : (
        <View key={row.key} className="border-t border-border-subtle">
          {row}
        </View>
      ),
    );
}

function PriceField(props: {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly placeholder: string;
  readonly value: string;
  readonly keyboardType?: "decimal-pad";
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <View className="gap-1 px-4 py-3">
      <Text textRole="footnote" className="text-foreground-muted">
        {props.label}
      </Text>
      <TextInput
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        value={props.value}
        editable={!props.disabled}
        onChangeText={props.onChange}
        keyboardType={props.keyboardType}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder={props.placeholder}
        placeholderTextColorClassName="accent-foreground-muted"
        className="min-h-8 font-sans text-base text-foreground"
      />
    </View>
  );
}
