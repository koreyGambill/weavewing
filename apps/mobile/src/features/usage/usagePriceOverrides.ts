import {
  sessionGrantsScope,
  AuthSettingsWriteScope,
  UsageModelPriceOverride,
  type AuthSessionState,
  type EnvironmentId,
  type ManagedPolicySummary,
  type ServerConfig,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";

export const USAGE_PRICE_FIELDS = [
  { key: "inputCostPerMillionTokens", label: "Input", optional: false },
  { key: "outputCostPerMillionTokens", label: "Output", optional: false },
  { key: "cacheReadCostPerMillionTokens", label: "Cache read", optional: true },
  { key: "cacheWriteCostPerMillionTokens", label: "Cache write", optional: true },
] as const;

export type UsagePriceField = (typeof USAGE_PRICE_FIELDS)[number]["key"];

export type UsagePriceDraft = { readonly model: string } & Readonly<
  Record<UsagePriceField, string>
>;

export function usagePriceDraft(model = "", price?: UsageModelPriceOverride): UsagePriceDraft {
  return {
    model,
    inputCostPerMillionTokens: price?.inputCostPerMillionTokens.toString() ?? "",
    outputCostPerMillionTokens: price?.outputCostPerMillionTokens.toString() ?? "",
    cacheReadCostPerMillionTokens: price?.cacheReadCostPerMillionTokens?.toString() ?? "",
    cacheWriteCostPerMillionTokens: price?.cacheWriteCostPerMillionTokens?.toString() ?? "",
  };
}

const isUsagePrice = Schema.is(UsageModelPriceOverride);
const PRICE_TEXT = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/**
 * Reads the draft as dollars per million tokens, accepting a comma decimal. A blank cache rate is
 * left out so the server uses the input rate; an explicit zero means free.
 */
export function parseUsagePriceDraft(
  draft: UsagePriceDraft,
):
  | { readonly model: string; readonly price: UsageModelPriceOverride }
  | { readonly error: string } {
  const model = draft.model.trim();
  if (model === "") return { error: "Enter a model ID." };
  const rates: Partial<Record<UsagePriceField, number>> = {};
  for (const field of USAGE_PRICE_FIELDS) {
    const raw = draft[field.key].trim().replace(",", ".");
    if (raw === "") {
      if (field.optional) continue;
      return { error: `Enter an ${field.label.toLowerCase()} price.` };
    }
    const value = PRICE_TEXT.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isFinite(value)) {
      return { error: `${field.label} must be a number of dollars, 0 or more.` };
    }
    rates[field.key] = value;
  }
  const price = {
    inputCostPerMillionTokens: rates.inputCostPerMillionTokens,
    outputCostPerMillionTokens: rates.outputCostPerMillionTokens,
    ...(rates.cacheReadCostPerMillionTokens === undefined
      ? {}
      : { cacheReadCostPerMillionTokens: rates.cacheReadCostPerMillionTokens }),
    ...(rates.cacheWriteCostPerMillionTokens === undefined
      ? {}
      : { cacheWriteCostPerMillionTokens: rates.cacheWriteCostPerMillionTokens }),
  };
  if (!isUsagePrice(price)) return { error: "Prices must be numbers of dollars, 0 or more." };
  return { model, price };
}

export type UsagePriceAccess = "granted" | "pending" | "denied";

export function usagePriceAccess(
  session: AsyncResult.AsyncResult<AuthSessionState, unknown>,
): UsagePriceAccess {
  if (session._tag === "Failure") return "denied";
  const state = AsyncResult.getOrElse(session, () => null);
  if (state === null) return session.waiting ? "pending" : "denied";
  return sessionGrantsScope(state, AuthSettingsWriteScope) ? "granted" : "denied";
}

/** What the editor knows about its one environment, read from live state at render and at submit. */
export interface UsagePriceEnvironment {
  readonly label: string;
  readonly connected: boolean;
  /** Null until the environment's server config has loaded. */
  readonly settings: Pick<ServerSettings, "usagePriceOverrides" | "usageModelAliases"> | null;
  readonly supported: boolean;
  readonly policy: ManagedPolicySummary | undefined;
  readonly access: UsagePriceAccess;
}

export function readUsagePriceEnvironment(
  presentation: {
    readonly entry: { readonly target: { readonly label: string } };
    readonly connection: { readonly phase: string };
    readonly serverConfig: Pick<ServerConfig, "settings" | "managedPolicy" | "environment"> | null;
  },
  session: AsyncResult.AsyncResult<AuthSessionState, unknown>,
): UsagePriceEnvironment {
  const config = presentation.serverConfig;
  return {
    label: presentation.entry.target.label,
    connected: presentation.connection.phase === "connected",
    settings: config?.settings ?? null,
    supported: config?.environment.capabilities.usagePriceOverrides === true,
    policy: config?.managedPolicy,
    access: usagePriceAccess(session),
  };
}

/** Why prices cannot be edited on the environment right now, or null when they can. */
export function usagePriceEditBlock(
  environment: UsagePriceEnvironment,
  model?: string,
): string | null {
  if (!environment.connected)
    return `${environment.label} is disconnected. Reconnect to edit prices.`;
  if (environment.settings === null) return `Loading prices from ${environment.label}…`;
  if (!environment.supported) return `Update ${environment.label} to edit model prices.`;
  if (environment.access === "pending") return "Checking permissions…";
  if (environment.access === "denied") {
    return `Read-only access. Editing prices needs settings access on ${environment.label}.`;
  }
  if (environment.policy?.lockedSettings.includes("usagePriceOverrides")) {
    return `Managed by ${environment.policy.organization}.`;
  }
  if (model === undefined) return null;
  return managedModelBlock(environment, model) ?? mappedModelBlock(environment, model);
}

export function usagePriceEnvironmentId(
  available: readonly EnvironmentId[],
  chosen: EnvironmentId | null,
  editor: { readonly environmentId: EnvironmentId } | null,
): EnvironmentId | null {
  if (editor !== null) return editor.environmentId;
  if (chosen !== null) return chosen;
  return available.length === 1 ? available[0]! : null;
}

function managedModelBlock(environment: UsagePriceEnvironment, model: string) {
  const policy = environment.policy;
  const path = `usagePriceOverrides.${model}`;
  const locked = policy?.lockedSettings;
  if (
    policy &&
    (locked?.includes(path) ||
      USAGE_PRICE_FIELDS.some((field) => locked?.includes(`${path}.${field.key}`)))
  ) {
    return `${model}'s price is managed by ${policy.organization}.`;
  }
  return null;
}

function own<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** Usage follows aliases to the final model and ignores any path that reaches a cycle. */
export function usagePriceAlias(
  aliases: Readonly<Record<string, string>> | undefined,
  model: string,
): string | undefined {
  const visited = new Set<string>();
  let current = model;
  let next = own(aliases, current);
  while (next !== undefined) {
    if (visited.has(current)) return undefined;
    visited.add(current);
    current = next;
    next = own(aliases, current);
  }
  return current === model ? undefined : current;
}

function mappedModelBlock(environment: UsagePriceEnvironment, model: string) {
  const alias = usagePriceAlias(environment.settings?.usageModelAliases, model);
  return alias === undefined
    ? null
    : `${model} is mapped to ${alias}, so it uses that model's price. Change the mapping on web or desktop first.`;
}

export function sameUsagePrice(
  left: UsageModelPriceOverride | undefined,
  right: UsageModelPriceOverride | undefined,
) {
  if (left === undefined || right === undefined) return left === right;
  return USAGE_PRICE_FIELDS.every((field) => left[field.key] === right[field.key]);
}

type UsagePricePlan = { readonly patch: ServerSettingsPatch | null } | { readonly error: string };

/**
 * Plans a keyed write of one model's price against the environment's current state, so every
 * other model, price and mapping keeps its server value. `base` is the model's price when the
 * form opened, or null for a new price; a price that moved since then is refused.
 */
export function planUsagePriceSave(input: {
  readonly environment: UsagePriceEnvironment;
  readonly draft: UsagePriceDraft;
  readonly base: { readonly model: string; readonly price: UsageModelPriceOverride } | null;
}): UsagePricePlan {
  const { environment, base } = input;
  const blocked = usagePriceEditBlock(environment);
  if (blocked !== null) return { error: blocked };
  const parsed = parseUsagePriceDraft(
    base === null ? input.draft : { ...input.draft, model: base.model },
  );
  if ("error" in parsed) return parsed;
  const { model, price } = parsed;
  const modelBlock = managedModelBlock(environment, model) ?? mappedModelBlock(environment, model);
  if (modelBlock !== null) return { error: modelBlock };
  const current = own(environment.settings?.usagePriceOverrides, model);
  if (base === null) {
    if (current !== undefined) {
      return { error: `${model} already has a price. Edit it from the list.` };
    }
  } else {
    if (!sameUsagePrice(current, base.price)) {
      return {
        error:
          current === undefined
            ? `${model}'s price was removed on ${environment.label} since you opened it.`
            : `${model}'s price changed on ${environment.label}. Reopen it from the list to review the current price.`,
      };
    }
    if (sameUsagePrice(price, base.price)) return { patch: null };
  }
  return { patch: { usagePriceOverrides: { [model]: price } } };
}

/** Plans removing one model's price; `price` is the value the user chose to remove. */
export function planUsagePriceRemoval(input: {
  readonly environment: UsagePriceEnvironment;
  readonly model: string;
  readonly price: UsageModelPriceOverride;
}): UsagePricePlan {
  const { environment, model } = input;
  const blocked = usagePriceEditBlock(environment, model);
  if (blocked !== null) return { error: blocked };
  const current = own(environment.settings?.usagePriceOverrides, model);
  if (current === undefined) return { patch: null };
  if (!sameUsagePrice(current, input.price)) {
    return {
      error: `${model}'s price changed on ${environment.label}. Review the latest price before removing it.`,
    };
  }
  return { patch: { usagePriceOverrides: { [model]: null } } };
}

function dollars(value: number) {
  return `$${value}`;
}

/** "Input $3 · Output $15 · Cache read $0.3 · Cache write at input rate", per million tokens. */
export function describeUsagePrice(price: UsageModelPriceOverride) {
  return USAGE_PRICE_FIELDS.map((field) => {
    const value = price[field.key];
    return `${field.label} ${value === undefined ? "at input rate" : dollars(value)}`;
  }).join(" · ");
}
