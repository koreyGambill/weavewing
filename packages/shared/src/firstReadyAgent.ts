import {
  DEFAULT_MODEL_BY_PROVIDER,
  defaultInstanceIdForDriver,
  isProviderAvailable,
  PROVIDER_DISPLAY_NAMES,
  type ModelSelection,
  type ProjectId,
  ProviderDriverKind,
  resolveProjectProviderInstanceEnabled,
  type ServerProvider,
  type ServerSettings,
} from "@weave/contracts";

/** Asked first, in this order; any other agent follows in the server's order. */
const PREFERRED_DRIVERS = [
  ProviderDriverKind.make("codex"),
  ProviderDriverKind.make("claudeAgent"),
] as const;

const driverRank = ({ driver }: ServerProvider): number => {
  const rank = PREFERRED_DRIVERS.findIndex((preferred) => preferred === driver);
  return rank === -1 ? PREFERRED_DRIVERS.length : rank;
};

const instanceRank = ({ driver, instanceId }: ServerProvider): number =>
  instanceId === defaultInstanceIdForDriver(driver) ? 0 : 1;

/** Installed, signed in and turned on, by its last status check. */
const isReady = (provider: ServerProvider): boolean =>
  provider.enabled &&
  provider.installed &&
  provider.status === "ready" &&
  provider.auth.status !== "unauthenticated" &&
  isProviderAvailable(provider);

const defaultModel = ({ driver, models }: ServerProvider): string | undefined => {
  const current = models.filter((model) => !model.isCustom && model.isLegacy !== true);
  return (
    current.find((model) => model.isDefault)?.slug ??
    current[0]?.slug ??
    models[0]?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[driver]
  );
};

/**
 * The agent a new thread starts with while nobody has chosen a model: Codex if it is ready, then
 * Claude, then any other. Undefined when none is ready.
 */
export function firstReadyAgent(
  providers: ReadonlyArray<ServerProvider>,
): ServerProvider | undefined {
  // `filter` copies, so the sort leaves the caller's list alone.
  return providers
    .filter((provider) => isReady(provider) && defaultModel(provider) !== undefined)
    .sort(
      (left, right) =>
        driverRank(left) - driverRank(right) ||
        (left.driver === right.driver ? instanceRank(left) - instanceRank(right) : 0),
    )[0];
}

/**
 * What to do first when no agent is ready, as the start of a sentence: "Sign in to Codex or
 * Claude", or "Set up an agent" when none of the installed ones is waiting for a sign-in.
 */
export function agentSetupHint(providers: ReadonlyArray<ServerProvider>): string {
  const names = new Set(
    providers
      .filter(
        (provider) =>
          provider.enabled &&
          provider.installed &&
          provider.auth.status === "unauthenticated" &&
          isProviderAvailable(provider),
      )
      .sort((left, right) => driverRank(left) - driverRank(right))
      .map(
        ({ displayName, driver }) =>
          displayName?.trim() || (PROVIDER_DISPLAY_NAMES[driver] ?? driver),
      ),
  );
  if (names.size === 0) return "Set up an agent";
  return names.size > 2 ? "Sign in to an agent" : `Sign in to ${[...names].join(" or ")}`;
}

/** `firstReadyAgent` among those the project allows, with its default model. */
export function firstReadyAgentSelection(
  providers: ReadonlyArray<ServerProvider>,
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  projectId: ProjectId | null,
): ModelSelection | null {
  const agent = firstReadyAgent(
    providers.filter(({ instanceId }) =>
      resolveProjectProviderInstanceEnabled(settings, projectId, instanceId),
    ),
  );
  const model = agent && defaultModel(agent);
  return agent && model ? { instanceId: agent.instanceId, model } : null;
}
