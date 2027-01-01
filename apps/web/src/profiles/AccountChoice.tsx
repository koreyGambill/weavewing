import type { EnvironmentId, ProviderInstanceId } from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useId } from "react";

import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { Checkbox } from "../components/ui/checkbox";
import {
  brandProviderInstanceEntries,
  deriveProviderInstanceEntries,
  type ProviderInstanceEntry,
} from "../providerInstances";
import { serverEnvironment } from "../state/server";

/** The computer's accounts that are on somewhere, and which of them the first profile leaves out. */
export function useAccounts(environmentId: EnvironmentId) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const settings = useAtomValue(serverEnvironment.settingsByProfileAtom(environmentId))?.settings;
  if (providers === null || settings === undefined) return { accounts: [], withheldByFirst: [] };
  const accounts = brandProviderInstanceEntries(
    deriveProviderInstanceEntries(providers),
    settings,
  ).filter(({ enabled }) => enabled);
  return { accounts, withheldByFirst: settings.withheldProviderInstances };
}

/** What tells apart accounts that go by the same name. Never their address, which Settings blurs. */
function detailOf(account: ProviderInstanceEntry, accounts: ReadonlyArray<ProviderInstanceEntry>) {
  const { auth } = account.snapshot;
  const alike = accounts.filter(({ displayName }) => displayName === account.displayName);
  if (alike.length < 2) return auth.label;
  const labels = new Set(alike.map(({ snapshot }) => snapshot.auth.label));
  return labels.size === alike.length ? auth.label : account.instanceId;
}

/** A check mark for each account the new profile offers. */
export function AccountChoice(props: {
  readonly accounts: ReadonlyArray<ProviderInstanceEntry>;
  readonly withheld: ReadonlyArray<ProviderInstanceId>;
  readonly onChange: (withheld: ReadonlyArray<ProviderInstanceId>) => void;
}) {
  const { accounts, withheld, onChange } = props;
  const id = useId();
  const isNone = accounts.every(({ instanceId }) => withheld.includes(instanceId));
  return (
    <fieldset className="grid min-w-0 gap-1.5" aria-describedby={isNone ? `${id}-none` : undefined}>
      <legend className="mb-1.5 text-xs font-medium text-muted-foreground">
        Accounts its agents may use
      </legend>
      <div className="max-h-40 overflow-y-auto rounded-lg border border-border/60">
        {accounts.map((account) => {
          const { instanceId } = account;
          const others = withheld.filter((other) => other !== instanceId);
          const detail = detailOf(account, accounts);
          return (
            <label
              key={instanceId}
              className="flex items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/25"
            >
              <Checkbox
                checked={!withheld.includes(instanceId)}
                onCheckedChange={(isOn) => onChange(isOn ? others : [...others, instanceId])}
              />
              <ProviderInstanceIcon
                driverKind={account.driverKind}
                displayName={account.displayName}
                accentColor={account.accentColor}
                acpRegistryIconUrl={account.acpRegistryIconUrl}
                showBadge={Boolean(account.accentColor)}
                className="size-5"
                iconClassName="size-4 text-foreground/80"
              />
              <span className="min-w-0 truncate">
                {account.displayName}
                {detail ? <span className="text-muted-foreground"> · {detail}</span> : null}
              </span>
            </label>
          );
        })}
      </div>
      {isNone ? (
        <p id={`${id}-none`} role="status" className="text-xs text-destructive">
          Choose at least one account, or no agent can work in this profile.
        </p>
      ) : null}
    </fieldset>
  );
}
