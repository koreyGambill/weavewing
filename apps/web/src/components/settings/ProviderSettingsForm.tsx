import { useId, useState, type ReactNode } from "react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  acceptsSecretReference,
  isSecretReference,
  isSecretSetting,
  type EnvironmentId,
  type ProviderSettingsFormAnnotation,
  type ProviderSettingsFormControl,
  type ProviderSettingsFormOption,
  type ProviderSettingsFormPreset,
  type ProviderSettingsFormSchemaAnnotation,
  type SecretReference,
} from "@weave/contracts";
import { ChevronDownIcon, PlusIcon, XIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { Button, InlineButton } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { DraftInput } from "../ui/draft-input";
import { Input } from "../ui/input";
import { SecretInput } from "./SecretInput";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { ProviderClientDefinition } from "@weave/provider-core/client";

export type SettingsFormDefinition = Pick<ProviderClientDefinition, "settingsSchema"> & {
  readonly driverKind?: ProviderClientDefinition["driverKind"];
};
import { SettingsRow } from "./settingsLayout";

export interface ProviderSettingsFieldModel {
  readonly key: string;
  readonly control: ProviderSettingsFormControl;
  readonly label: string;
  readonly description?: string | undefined;
  readonly placeholder?: string | undefined;
  readonly clearWhenEmpty: "omit" | "persist";
  /** Kept in the server's secret store: a saved value arrives as `SECRET_REDACTED` and never shows. */
  readonly secret?: boolean | undefined;
  /** Typed `SettingsSecretValue`: may name a secret provider reference instead of a value. */
  readonly acceptsSecretReference?: boolean | undefined;
  readonly defaultBooleanValue?: boolean | undefined;
  /** Whether the field's schema decodes a typed string; one it rejects is never stored. */
  readonly accepts?: ((value: string) => boolean) | undefined;

  readonly options?: ReadonlyArray<ProviderSettingsFormOption> | undefined;
  readonly presets?: ReadonlyArray<ProviderSettingsFormPreset> | undefined;
  /** What a checklist's schema decodes when nothing is saved, shown until the user saves a list. */
  readonly defaultSelection?: ReadonlyArray<string> | undefined;
  /** Which options a checklist's stored list holds: the ticked ones, or the unticked ones. */
  readonly checklistStores?: "checked" | "unchecked" | undefined;
  /** A select whose schema reads a value it does not offer as its first option. */
  readonly unofferedValuesReadAsFirst?: boolean | undefined;
  readonly recommended?: boolean | string | undefined;
  readonly why?: string | undefined;
}

function titleizeFieldKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .replace(/^./, (char) => char.toUpperCase());
}

function readFieldAnnotations(
  fieldSchema: ProviderClientDefinition["settingsSchema"]["fields"][string],
) {
  return Schema.resolveAnnotationsKey(fieldSchema) ?? Schema.resolveAnnotations(fieldSchema);
}

function readFieldAnnotationString(
  fieldSchema: ProviderClientDefinition["settingsSchema"]["fields"][string],
  key: "title" | "description",
): string | undefined {
  const annotations = readFieldAnnotations(fieldSchema);
  const value = annotations?.[key];
  return typeof value === "string" ? value : undefined;
}

function readProviderSettingsFormAnnotation(
  fieldSchema: ProviderClientDefinition["settingsSchema"]["fields"][string],
): ProviderSettingsFormAnnotation {
  const annotation = readFieldAnnotations(fieldSchema)?.providerSettingsForm;
  return annotation ?? {};
}

function readProviderSettingsFormSchemaAnnotation(
  definition: SettingsFormDefinition,
): ProviderSettingsFormSchemaAnnotation {
  return Schema.resolveAnnotations(definition.settingsSchema)?.providerSettingsFormSchema ?? {};
}

function readFieldBooleanDefault(
  fieldSchema: ProviderClientDefinition["settingsSchema"]["fields"][string],
): boolean | undefined {
  const decodeDefault = Schema.decodeUnknownOption(fieldSchema as Schema.Decoder<unknown>);
  const decoded = decodeDefault(undefined);
  return Option.isSome(decoded) && typeof decoded.value === "boolean" ? decoded.value : undefined;
}

function readFieldStringsDefault(
  fieldSchema: ProviderClientDefinition["settingsSchema"]["fields"][string],
): ReadonlyArray<string> {
  const decoded = Schema.decodeOption(fieldSchema as Schema.Decoder<unknown>)(undefined);
  return Option.isSome(decoded) && Array.isArray(decoded.value)
    ? decoded.value.filter((item): item is string => typeof item === "string")
    : [];
}

function fieldAcceptsString(
  fieldSchema: ProviderClientDefinition["settingsSchema"]["fields"][string],
): (value: string) => boolean {
  const decode = Schema.decodeUnknownOption(fieldSchema as Schema.Decoder<unknown>);
  return (value) => Option.isSome(decode(value));
}

export function deriveProviderSettingsFields(
  definition: SettingsFormDefinition,
  value?: unknown,
): ReadonlyArray<ProviderSettingsFieldModel> {
  const isLocalAcp =
    definition.driverKind === "acpRegistry" &&
    readProviderConfigString(value, "source") === "local";
  const schemaAnnotation = readProviderSettingsFormSchemaAnnotation(definition);
  const orderedKeys = new Map(
    (schemaAnnotation.order ?? []).map((key, index) => [key, index] as const),
  );
  const orderFallbackOffset = orderedKeys.size;

  return Object.keys(definition.settingsSchema.fields)
    .map((key, index) => ({ key, index }))
    .toSorted((left, right) => {
      return (
        (orderedKeys.get(left.key) ?? orderFallbackOffset + left.index) -
        (orderedKeys.get(right.key) ?? orderFallbackOffset + right.index)
      );
    })
    .flatMap(({ key }) => {
      const fieldSchema = definition.settingsSchema.fields[key]!;
      const formAnnotation = readProviderSettingsFormAnnotation(fieldSchema);
      if (formAnnotation.hidden) return [];
      if (isLocalAcp && key !== "source" && key !== "commandPath") return [];

      const annotatedTitle = readFieldAnnotationString(fieldSchema, "title");
      const annotatedDescription = readFieldAnnotationString(fieldSchema, "description");
      return [
        {
          key,
          control: formAnnotation.control ?? "text",
          label:
            isLocalAcp && key === "commandPath"
              ? "Executable"
              : (annotatedTitle ?? titleizeFieldKey(key)),
          ...(isLocalAcp && key === "commandPath"
            ? { description: "Executable name or path on this environment." }
            : annotatedDescription !== undefined
              ? { description: annotatedDescription }
              : {}),
          ...(isLocalAcp && key === "commandPath"
            ? { placeholder: "e.g. dsh" }
            : formAnnotation.placeholder !== undefined
              ? { placeholder: formAnnotation.placeholder }
              : {}),
          clearWhenEmpty: formAnnotation.clearWhenEmpty ?? "omit",
          ...(isSecretSetting(fieldSchema) ? { secret: true } : {}),
          ...(acceptsSecretReference(fieldSchema) ? { acceptsSecretReference: true } : {}),
          ...(formAnnotation.control === "switch"
            ? { defaultBooleanValue: readFieldBooleanDefault(fieldSchema) }
            : {}),
          accepts: fieldAcceptsString(fieldSchema),
          ...((formAnnotation.control === "select" || formAnnotation.control === "checklist") &&
          formAnnotation.options
            ? { options: formAnnotation.options }
            : {}),
          ...(formAnnotation.control === "select" && formAnnotation.unofferedValuesReadAsFirst
            ? { unofferedValuesReadAsFirst: true }
            : {}),
          ...(formAnnotation.recommended !== undefined
            ? { recommended: formAnnotation.recommended }
            : {}),
          ...(formAnnotation.why !== undefined ? { why: formAnnotation.why } : {}),
          ...(formAnnotation.control === "checklist" && formAnnotation.presets
            ? { presets: formAnnotation.presets }
            : {}),
          ...(formAnnotation.control === "checklist"
            ? {
                defaultSelection: readFieldStringsDefault(fieldSchema),
                checklistStores: formAnnotation.checklistStores ?? "checked",
              }
            : {}),
        } satisfies ProviderSettingsFieldModel,
      ];
    });
}

let commandArgumentDraftId = 0;
/**
 * Editable rows seeded from a configured value. `seen` is the value the rows
 * were last reconciled against; `lastPublished` is what the rows last sent to
 * the owner, so its echo does not reseed rows (and drop their ids) mid-edit.
 */
export interface RowsDraft<V, R> {
  readonly rows: ReadonlyArray<R>;
  readonly seen: V;
  readonly lastPublished: V | undefined;
}

export function seedRowsDraft<V, R>(
  value: V,
  toRows: (value: V) => ReadonlyArray<R>,
): RowsDraft<V, R> {
  return { rows: toRows(value), seen: value, lastPublished: undefined };
}

/** Reseeds the rows when the configured value changes from outside this editor. */
export function reconcileRowsDraft<V, R>(
  draft: RowsDraft<V, R>,
  incoming: V,
  equal: (left: V, right: V) => boolean,
  toRows: (value: V) => ReadonlyArray<R>,
): RowsDraft<V, R> {
  if (draft.seen === incoming || equal(draft.seen, incoming)) return draft;
  const echo = draft.lastPublished !== undefined && equal(draft.lastPublished, incoming);
  return { rows: echo ? draft.rows : toRows(incoming), seen: incoming, lastPublished: undefined };
}

const makeCommandArgumentDraftRow = (value: string) => ({
  id: `provider-argument-${commandArgumentDraftId++}`,
  value,
});

const toCommandArgumentRows = (args: ReadonlyArray<string>) =>
  args.map(makeCommandArgumentDraftRow);

function commandArgumentsEqual(left: ReadonlyArray<string>, right: ReadonlyArray<string>) {
  return left.length === right.length && left.every((argument, index) => argument === right[index]);
}

function configuredCommandArgs(value: ProviderSettingsFormProps["value"]) {
  const configured =
    value !== null && typeof value === "object"
      ? (value as Record<string, unknown>).commandArgs
      : undefined;
  return Array.isArray(configured)
    ? configured.filter((argument): argument is string => typeof argument === "string")
    : [];
}

function ProviderCommandArguments({
  value,
  onChange,
  managedReason,
}: Pick<ProviderSettingsFormProps, "value" | "onChange"> & {
  readonly managedReason: string | undefined;
}) {
  const args = configuredCommandArgs(value);
  const [storedDraft, setDraft] = useState(() => seedRowsDraft(args, toCommandArgumentRows));
  const draft = reconcileRowsDraft(storedDraft, args, commandArgumentsEqual, toCommandArgumentRows);
  if (draft !== storedDraft) setDraft(draft);
  const rows = draft.rows;

  const updateArguments = (nextRows: typeof rows) => {
    const next = nextRows.map((row) => row.value);
    setDraft({ rows: nextRows, seen: draft.seen, lastPublished: next });
    const config =
      value !== null && typeof value === "object" ? { ...(value as Record<string, unknown>) } : {};
    onChange({ ...config, commandArgs: next });
  };

  return (
    <SettingsRow
      title="Arguments"
      description="One literal argument per row, in launch order."
      managed={managedReason}
      control={
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => updateArguments([...rows, makeCommandArgumentDraftRow("")])}
        >
          <PlusIcon />
          Add argument
        </Button>
      }
    >
      {rows.length > 0 ? (
        <div className="mt-3 min-w-0 space-y-2 pb-2">
          {rows.map((argument, index) =>
            managedReason !== undefined ? (
              <code key={argument.id} className="block min-w-0 truncate text-xs">
                {argument.value}
              </code>
            ) : (
              <div key={argument.id} className="flex min-w-0 items-center gap-1.5">
                <DraftInput
                  size="sm"
                  font="mono"
                  value={argument.value}
                  onCommit={(next) =>
                    updateArguments(
                      rows.map((current) =>
                        current.id === argument.id ? { ...current, value: next } : current,
                      ),
                    )
                  }
                  aria-label={`Argument ${index + 1}`}
                  spellCheck={false}
                />
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-destructive"
                  onClick={() =>
                    updateArguments(rows.filter((current) => current.id !== argument.id))
                  }
                  aria-label={`Remove argument ${index + 1}`}
                >
                  <XIcon />
                </Button>
              </div>
            ),
          )}
        </div>
      ) : null}
    </SettingsRow>
  );
}

function readProviderConfigString(config: unknown, key: string): string {
  if (config === null || typeof config !== "object") return "";
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

/** The checklist's stored list: the saved list, or the schema default when none is saved. */
export function readChecklistSelection(
  config: unknown,
  field: ProviderSettingsFieldModel,
): ReadonlyArray<string> {
  const value =
    config !== null && typeof config === "object"
      ? (config as Record<string, unknown>)[field.key]
      : undefined;
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : (field.defaultSelection ?? []);
}

/** Whether an option shows ticked: in the stored list, or out of it when the list holds unticked ones. */
export function checklistOptionChecked(
  config: unknown,
  field: ProviderSettingsFieldModel,
  option: string,
): boolean {
  const stored = readChecklistSelection(config, field).includes(option);
  return field.checklistStores === "unchecked" ? !stored : stored;
}

/** Ticks or unticks one option, adding it to or removing it from the stored list to match. */
export function nextProviderConfigWithChecklistOption(
  config: unknown,
  field: ProviderSettingsFieldModel,
  option: string,
  checked: boolean,
): Record<string, unknown> | undefined {
  const stored = readChecklistSelection(config, field);
  const inStored = field.checklistStores === "unchecked" ? !checked : checked;
  return nextProviderConfigWithChecklist(
    config,
    field,
    inStored ? [...stored, option] : stored.filter((item) => item !== option),
  );
}

/** Keeps the field's option order, so a saved list does not depend on click order. */
export function nextProviderConfigWithChecklist(
  config: unknown,
  field: ProviderSettingsFieldModel,
  selected: ReadonlyArray<string>,
): Record<string, unknown> | undefined {
  const base: Record<string, unknown> =
    config !== null && typeof config === "object" ? { ...(config as Record<string, unknown>) } : {};
  const next = (field.options ?? [])
    .map((option) => option.value)
    .filter((value) => selected.includes(value));
  if (next.length === 0 && field.clearWhenEmpty === "omit") {
    delete base[field.key];
  } else {
    base[field.key] = next;
  }
  return Object.keys(base).length > 0 ? base : undefined;
}

function hasSavedValue(config: unknown, key: string): boolean {
  return (
    config !== null &&
    typeof config === "object" &&
    (config as Record<string, unknown>)[key] !== undefined
  );
}

/** Whether a checklist preset already describes the saved state. */
export function checklistPresetApplied(
  config: unknown,
  field: ProviderSettingsFieldModel,
  preset: ProviderSettingsFormPreset,
): boolean {
  if ("resetToDefault" in preset) return !hasSavedValue(config, field.key);
  const selected = readChecklistSelection(config, field);
  return (
    preset.values.length === selected.length &&
    preset.values.every((item) => selected.includes(item))
  );
}

/** A reset preset removes the saved value; any other preset saves its list. */
export function nextProviderConfigWithPreset(
  config: unknown,
  field: ProviderSettingsFieldModel,
  preset: ProviderSettingsFormPreset,
): Record<string, unknown> | undefined {
  if (!("resetToDefault" in preset)) {
    return nextProviderConfigWithChecklist(config, field, preset.values);
  }
  const base: Record<string, unknown> =
    config !== null && typeof config === "object" ? { ...(config as Record<string, unknown>) } : {};
  delete base[field.key];
  return Object.keys(base).length > 0 ? base : undefined;
}

function ProviderSettingsChecklist({
  field,
  value,
  inputId,
  disabled,
  onChange,
}: {
  readonly field: ProviderSettingsFieldModel;
  readonly value: unknown;
  readonly inputId: string;
  readonly disabled: boolean;
  readonly onChange: ProviderSettingsFormProps["onChange"];
}) {
  return (
    <ul className="mt-3 grid gap-2 pb-2" aria-label={field.label}>
      {(field.options ?? []).map((option) => {
        const optionId = `${inputId}-${option.value}`;
        const describedBy = [
          option.description ? `${optionId}-description` : null,
          option.estimatedTokens === undefined ? null : `${optionId}-tokens`,
        ].filter((id) => id !== null);
        return (
          <li key={option.value} className="flex min-w-0 items-start gap-2">
            <Checkbox
              id={optionId}
              className="mt-0.5"
              checked={checklistOptionChecked(value, field, option.value)}
              disabled={disabled}
              aria-labelledby={`${optionId}-label`}
              aria-describedby={describedBy.length > 0 ? describedBy.join(" ") : undefined}
              onCheckedChange={(next) =>
                onChange(nextProviderConfigWithChecklistOption(value, field, option.value, next))
              }
            />
            <label htmlFor={optionId} className="min-w-0 flex-1 text-xs">
              <span id={`${optionId}-label`} className="font-medium text-foreground">
                {option.label}
              </span>
              {option.description ? (
                <span id={`${optionId}-description`} className="block text-muted-foreground">
                  {option.description}
                </span>
              ) : null}
            </label>
            {option.estimatedTokens === undefined ? null : (
              <span className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums">
                <span aria-hidden="true">~{option.estimatedTokens.toLocaleString("en-US")}</span>
                <span id={`${optionId}-tokens`} className="sr-only">
                  About {option.estimatedTokens.toLocaleString("en-US")} tokens, an estimate
                </span>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ProviderSettingsChecklistActions({
  field,
  value,
  disabled,
  onChange,
}: {
  readonly field: ProviderSettingsFieldModel;
  readonly value: unknown;
  readonly disabled: boolean;
  readonly onChange: ProviderSettingsFormProps["onChange"];
}) {
  // An action that is already applied stays focusable: disabling the button the keyboard just
  // used would drop focus out of the checklist.
  return (
    <div className="flex flex-wrap gap-2">
      {(field.presets ?? []).map((preset) => {
        const applied = checklistPresetApplied(value, field, preset);
        // The tooltip always wraps the button, so applying a preset never remounts it and drops focus.
        return (
          <Tooltip key={preset.label} disabled={!applied || disabled}>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  aria-disabled={applied || undefined}
                  onClick={() => {
                    if (!applied) onChange(nextProviderConfigWithPreset(value, field, preset));
                  }}
                >
                  {preset.label}
                </Button>
              }
            />
            <TooltipPopup side="top">Already applied</TooltipPopup>
          </Tooltip>
        );
      })}
    </div>
  );
}

function readProviderConfigBoolean(config: unknown, key: string, defaultValue = false): boolean {
  if (config === null || typeof config !== "object") return defaultValue;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "boolean" ? value : defaultValue;
}

export function nextProviderConfigWithFieldValue(
  config: unknown,
  field: ProviderSettingsFieldModel,
  value: string | boolean | SecretReference,
): Record<string, unknown> | undefined {
  const base: Record<string, unknown> =
    config !== null && typeof config === "object" ? { ...(config as Record<string, unknown>) } : {};

  if (typeof value === "object") {
    base[field.key] = value;
    return base;
  }

  if (typeof value === "boolean") {
    const emptyBooleanValue = field.defaultBooleanValue ?? false;
    if (field.clearWhenEmpty === "omit" && value === emptyBooleanValue) {
      delete base[field.key];
    } else {
      base[field.key] = value;
    }
    return Object.keys(base).length > 0 ? base : undefined;
  }

  const trimmed = value.trim();
  if (field.clearWhenEmpty === "omit" && trimmed.length === 0) {
    delete base[field.key];
  } else if (field.accepts?.(value) !== false) {
    base[field.key] = value;
  }
  return Object.keys(base).length > 0 ? base : undefined;
}

interface ProviderSettingsFormProps {
  readonly definition: SettingsFormDefinition;
  readonly value: unknown;
  readonly idPrefix: string;
  readonly variant: "card" | "dialog" | "settings";
  readonly onChange: (nextConfig: Record<string, unknown> | undefined) => void;
  /** Config keys an administrator's policy pins, shown inert with the reason. */
  readonly managed?: { readonly keys: ReadonlySet<string>; readonly reason: string } | undefined;
  /** Where the secret providers offered for `SettingsSecretValue` fields are configured. */
  readonly environmentId?: EnvironmentId | undefined;
}

function SecretSettingsControl({
  field,
  value,
  inputId,
  descriptionId,
  environmentId,
  onChange,
}: {
  readonly field: ProviderSettingsFieldModel;
  readonly value: unknown;
  readonly inputId: string;
  readonly descriptionId: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly onChange: ProviderSettingsFormProps["onChange"];
}) {
  const sources = useSecretSources(environmentId);
  const saved =
    value !== null && typeof value === "object"
      ? (value as Record<string, unknown>)[field.key]
      : undefined;
  const reference = isSecretReference(saved) ? saved : undefined;
  const configured = reference !== undefined || (typeof saved === "string" && saved.length > 0);
  return (
    <div className="flex w-full min-w-0 items-start gap-2 @min-[32rem]/settings-row:w-80">
      <SecretSourceInput
        id={inputId}
        aria-describedby={descriptionId}
        aria-label={field.label}
        size="sm"
        className="min-w-0 flex-1"
        value={reference ?? ""}
        configured={reference === undefined && configured}
        sources={sources}
        environmentId={environmentId}
        onCommit={(next) => onChange(nextProviderConfigWithFieldValue(value, field, next))}
        onSecretChange={(secret) =>
          onChange(nextProviderConfigWithFieldValue(value, field, secret ?? ""))
        }
      />
      {configured ? (
        <Button
          type="button"
          size="icon-sm"
          variant="ghost-destructive"
          onClick={() => onChange(nextProviderConfigWithFieldValue(value, field, ""))}
          aria-label={`Clear ${field.label}`}
        >
          <XIcon className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}

function ProviderSettingsSelect({
  field,
  value,
  inputId,
  descriptionId,
  size,
  className,
  onChange,
}: {
  readonly field: ProviderSettingsFieldModel;
  readonly value: unknown;
  readonly inputId: string;
  readonly descriptionId?: string | undefined;
  readonly size: "sm" | "xs";
  readonly className?: string | undefined;
  readonly onChange: ProviderSettingsFormProps["onChange"];
}) {
  const options = field.options ?? [];
  const fallback = options[0]?.value ?? "";
  const stored = readProviderConfigString(value, field.key);
  // Only a field whose schema reads an unoffered value as its first option may show it so; others
  // show the stored value, which the server rejects, rather than a default it is not using.
  const current =
    field.unofferedValuesReadAsFirst && !options.some((option) => option.value === stored)
      ? fallback
      : stored || fallback;
  const label = options.find((option) => option.value === current)?.label ?? current;
  return (
    <Select
      value={current}
      onValueChange={(next) => {
        if (typeof next !== "string") return;
        onChange(nextProviderConfigWithFieldValue(value, field, next === fallback ? "" : next));
      }}
    >
      <SelectTrigger
        id={inputId}
        size={size}
        className={className}
        aria-label={field.label}
        aria-describedby={descriptionId}
      >
        <SelectValue>{label}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
            {option.value === field.recommended ? (
              <span className="ml-2 text-xs text-muted-foreground">Recommended</span>
            ) : null}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function ProviderSettingsTextInput({
  field,
  value,
  inputId,
  descriptionId,
  onChange,
}: {
  readonly field: ProviderSettingsFieldModel;
  readonly value: unknown;
  readonly inputId: string;
  readonly descriptionId: string | undefined;
  readonly onChange: ProviderSettingsFormProps["onChange"];
}) {
  const [rejected, setRejected] = useState<string | null>(null);
  return (
    <div className="flex w-full min-w-0 flex-col gap-1 @min-[32rem]/settings-row:w-56">
      <DraftInput
        id={inputId}
        aria-describedby={descriptionId}
        size="sm"
        className="w-full max-w-full"
        type={field.control === "password" ? "password" : undefined}
        autoComplete={field.control === "password" ? "off" : undefined}
        value={rejected ?? readProviderConfigString(value, field.key)}
        placeholder={field.placeholder}
        onCommit={(next) => {
          const clears = field.clearWhenEmpty === "omit" && next.trim().length === 0;
          if (!clears && field.accepts?.(next) === false) {
            setRejected(next);
            return;
          }
          setRejected(null);
          onChange(nextProviderConfigWithFieldValue(value, field, next));
        }}
        aria-invalid={rejected !== null || undefined}
        spellCheck={false}
      />
      {rejected !== null ? (
        <p className="text-2xs text-destructive">Enter a valid value. It was not saved.</p>
      ) : null}
    </div>
  );
}

function recommendedLabel(field: ProviderSettingsFieldModel): string | undefined {
  if (typeof field.recommended === "boolean") return field.recommended ? "On" : "Off";
  return field.options?.find((option) => option.value === field.recommended)?.label;
}

/** What the setting changes, the recommended value, and its tradeoffs behind a "Why" toggle. */
function ProviderSettingsFieldHelp({
  field,
  id,
  className,
}: {
  readonly field: ProviderSettingsFieldModel;
  readonly id?: string | undefined;
  readonly className?: string | undefined;
}) {
  const whyId = useId();
  const [whyOpen, setWhyOpen] = useState(false);
  const recommended = recommendedLabel(field);
  if (!field.description && recommended === undefined && !field.why) return null;
  return (
    <span id={id} className={className}>
      {field.description}
      {recommended !== undefined || field.why ? (
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2">
          {recommended !== undefined ? <span>Recommended: {recommended}</span> : null}
          {field.why ? (
            <InlineButton
              aria-expanded={whyOpen}
              aria-controls={whyId}
              onClick={() => setWhyOpen((open) => !open)}
            >
              Why
              <ChevronDownIcon
                aria-hidden
                className={cn("size-3 transition-transform", whyOpen && "rotate-180")}
              />
            </InlineButton>
          ) : null}
        </span>
      ) : null}
      {field.why && whyOpen ? (
        <span id={whyId} className="mt-1 block">
          {field.why}
        </span>
      ) : null}
    </span>
  );
}

function FieldFrame(props: {
  readonly variant: ProviderSettingsFormProps["variant"];
  readonly children: ReactNode;
}) {
  if (props.variant === "card") {
    return <div>{props.children}</div>;
  }
  return <div className="grid gap-1.5">{props.children}</div>;
}

interface ProviderSettingsFieldRowProps {
  readonly field: ProviderSettingsFieldModel;
  readonly value: unknown;
  readonly idPrefix: string;
  readonly variant: ProviderSettingsFormProps["variant"];
  readonly onChange: ProviderSettingsFormProps["onChange"];
  readonly managedReason?: string | undefined;
  readonly environmentId: EnvironmentId | undefined;
}

function ProviderSettingsFieldRow({
  field,
  value,
  idPrefix,
  variant,
  onChange,
  managedReason,
  environmentId,
}: ProviderSettingsFieldRowProps) {
  const inputId = `${idPrefix}-${field.key}`;
  const descriptionClassName =
    variant === "dialog"
      ? "text-2xs text-muted-foreground"
      : "mt-1 block text-xs text-muted-foreground";
  const label = <span className="text-xs font-medium text-foreground">{field.label}</span>;
  const description = <ProviderSettingsFieldHelp field={field} className={descriptionClassName} />;

  if (field.control === "checklist") {
    const disabled = managedReason !== undefined;
    if (variant === "settings") {
      return (
        <SettingsRow
          title={field.label}
          description={<ProviderSettingsFieldHelp field={field} />}
          managed={managedReason}
        >
          {/* Below the description, so the help text keeps the row's full width. */}
          <div className="mt-2">
            <ProviderSettingsChecklistActions
              field={field}
              value={value}
              disabled={disabled}
              onChange={onChange}
            />
          </div>
          <ProviderSettingsChecklist
            field={field}
            value={value}
            inputId={inputId}
            disabled={disabled}
            onChange={onChange}
          />
        </SettingsRow>
      );
    }
    return (
      <FieldFrame variant={variant}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {label}
          <ProviderSettingsChecklistActions
            field={field}
            value={value}
            disabled={disabled}
            onChange={onChange}
          />
        </div>
        {description}
        <ProviderSettingsChecklist
          field={field}
          value={value}
          inputId={inputId}
          disabled={disabled}
          onChange={onChange}
        />
      </FieldFrame>
    );
  }

  if (variant === "settings") {
    const hasHelp =
      field.description !== undefined || field.recommended !== undefined || field.why !== undefined;
    const descriptionId = hasHelp ? `${inputId}-description` : undefined;
    const secretConfigured =
      field.secret === true && readProviderConfigString(value, field.key).length > 0;
    const control =
      field.control === "switch" ? (
        <Switch
          checked={readProviderConfigBoolean(value, field.key, field.defaultBooleanValue)}
          onCheckedChange={(checked) =>
            onChange(nextProviderConfigWithFieldValue(value, field, Boolean(checked)))
          }
          aria-label={field.label}
          aria-describedby={descriptionId}
        />
      ) : field.control === "select" ? (
        <ProviderSettingsSelect
          field={field}
          value={value}
          inputId={inputId}
          descriptionId={descriptionId}
          size="sm"
          className="w-full max-w-full @min-[32rem]/settings-row:w-56"
          onChange={onChange}
        />
      ) : field.control === "textarea" ? (
        <Textarea
          id={inputId}
          aria-describedby={descriptionId}
          className="w-full max-w-full @min-[32rem]/settings-row:w-[min(24rem,50cqw)]"
          value={readProviderConfigString(value, field.key)}
          onChange={(event) =>
            onChange(nextProviderConfigWithFieldValue(value, field, event.target.value))
          }
          placeholder={field.placeholder}
          spellCheck={false}
        />
      ) : field.acceptsSecretReference && environmentId !== undefined ? (
        <SecretSettingsControl
          field={field}
          value={value}
          inputId={inputId}
          descriptionId={descriptionId}
          environmentId={environmentId}
          onChange={onChange}
        />
      ) : field.secret ? (
        <div className="flex w-full min-w-0 items-center gap-2 @min-[32rem]/settings-row:w-56">
          <SecretInput
            id={inputId}
            aria-describedby={descriptionId}
            size="sm"
            className="min-w-0 flex-1"
            configured={secretConfigured}
            value=""
            onCommit={(next) => onChange(nextProviderConfigWithFieldValue(value, field, next))}
          />
          {secretConfigured ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-destructive"
              onClick={() => onChange(nextProviderConfigWithFieldValue(value, field, ""))}
              aria-label={`Clear ${field.label}`}
            >
              <XIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>
      ) : (
        <ProviderSettingsTextInput
          field={field}
          value={value}
          inputId={inputId}
          descriptionId={descriptionId}
          onChange={onChange}
        />
      );

    return (
      <SettingsRow
        title={
          field.control === "switch" ? field.label : <label htmlFor={inputId}>{field.label}</label>
        }
        description={
          hasHelp ? <ProviderSettingsFieldHelp field={field} id={descriptionId} /> : undefined
        }
        control={control}
        // Opening Why grows the row; a centred control would move away from the pointer.
        alignControl={field.why ? "start" : "center"}
        managed={managedReason}
      />
    );
  }

  if (field.control === "switch") {
    return (
      <FieldFrame variant={variant}>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            {label}
            {description}
          </div>
          <Switch
            checked={readProviderConfigBoolean(value, field.key, field.defaultBooleanValue)}
            onCheckedChange={(checked) =>
              onChange(nextProviderConfigWithFieldValue(value, field, Boolean(checked)))
            }
            aria-label={field.label}
          />
        </div>
      </FieldFrame>
    );
  }

  if (field.control === "select") {
    return (
      <FieldFrame variant={variant}>
        <label htmlFor={inputId} className={cn(variant === "card" && "block")}>
          {label}
          <ProviderSettingsSelect
            field={field}
            value={value}
            inputId={inputId}
            size="sm"
            className={cn("w-full", variant === "card" && "mt-1.5")}
            onChange={onChange}
          />
          {description}
        </label>
      </FieldFrame>
    );
  }

  if (field.control === "textarea") {
    return (
      <FieldFrame variant={variant}>
        <label htmlFor={inputId} className={cn(variant === "card" && "block")}>
          {label}
          <Textarea
            id={inputId}
            className={cn(variant === "card" && "mt-1.5")}
            value={readProviderConfigString(value, field.key)}
            onChange={(event) =>
              onChange(nextProviderConfigWithFieldValue(value, field, event.target.value))
            }
            placeholder={field.placeholder}
            spellCheck={false}
          />
          {description}
        </label>
      </FieldFrame>
    );
  }

  const type = field.control === "password" ? "password" : undefined;
  const BufferedInput = field.secret ? SecretInput : DraftInput;
  const ControlledInput = field.secret ? SecretInput : Input;
  return (
    <FieldFrame variant={variant}>
      <label htmlFor={inputId} className={cn(variant === "card" && "block")}>
        {label}
        {variant === "card" ? (
          <BufferedInput
            id={inputId}
            size="sm"
            className="mt-1.5"
            type={field.secret ? undefined : type}
            autoComplete={!field.secret && field.control === "password" ? "off" : undefined}
            value={readProviderConfigString(value, field.key)}
            onCommit={(next) => onChange(nextProviderConfigWithFieldValue(value, field, next))}
            placeholder={field.placeholder}
            spellCheck={false}
          />
        ) : (
          <ControlledInput
            id={inputId}
            type={field.secret ? undefined : type}
            autoComplete={!field.secret && field.control === "password" ? "off" : undefined}
            value={readProviderConfigString(value, field.key)}
            onChange={(event) =>
              onChange(nextProviderConfigWithFieldValue(value, field, event.target.value))
            }
            placeholder={field.placeholder}
            spellCheck={false}
          />
        )}
        {description}
      </label>
    </FieldFrame>
  );
}

export function ProviderSettingsForm({
  definition,
  value,
  idPrefix,
  variant,
  onChange,
  managed,
  environmentId,
}: ProviderSettingsFormProps) {
  const fields = deriveProviderSettingsFields(definition, value);
  const isLocalAcp =
    definition.driverKind === "acpRegistry" &&
    readProviderConfigString(value, "source") === "local";

  if (fields.length === 0) {
    return null;
  }

  return (
    <>
      {fields.map((field) => (
        <ProviderSettingsFieldRow
          key={field.key}
          field={field}
          value={value}
          idPrefix={idPrefix}
          variant={variant}
          onChange={onChange}
          managedReason={managed?.keys.has(field.key) ? managed.reason : undefined}
          environmentId={environmentId}
        />
      ))}
      {isLocalAcp ? (
        <ProviderCommandArguments
          value={value}
          onChange={onChange}
          managedReason={managed?.keys.has("commandArgs") ? managed.reason : undefined}
        />
      ) : null}
    </>
  );
}
