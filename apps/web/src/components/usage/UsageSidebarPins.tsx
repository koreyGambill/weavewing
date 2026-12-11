import { PinIcon, PinOffIcon } from "lucide-react";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { Toggle } from "../ui/toggle";
import { isPinned, limitAccountLabel, togglePin } from "./sidebarUsageLimits.logic";
import { useSidebarLimitAccounts, useSidebarUsagePins } from "./sidebarUsagePins";

/** Chooses which accounts the sidebar's limits chart shows. */
export function UsageSidebarPins() {
  const accounts = useSidebarLimitAccounts();
  const [pins, setPins] = useSidebarUsagePins();
  if (accounts.length === 0) return null;
  return (
    <section
      aria-label="Show in sidebar"
      className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs"
    >
      <span className="me-1 text-muted-foreground">Show in sidebar</span>
      {accounts.map((account) => {
        const label = limitAccountLabel(account);
        const pinned = isPinned(pins, account.key);
        return (
          <Toggle
            key={account.key}
            variant="outline"
            size="xs"
            aria-label={`Show ${label} in sidebar`}
            pressed={pinned}
            onPressedChange={() => setPins((current) => togglePin(current, account.key, accounts))}
          >
            <ProviderInstanceIcon
              driverKind={account.driver}
              displayName={providerClients.get(account.driver)?.label ?? String(account.driver)}
              accentColor={account.accentColor}
              indicatorBackground="var(--background)"
              className="size-4"
              iconClassName="size-3.5 text-foreground/80"
            />
            {label}
            {pinned ? (
              <PinIcon aria-hidden className="size-3.5" />
            ) : (
              <PinOffIcon aria-hidden className="size-3.5 opacity-40" />
            )}
          </Toggle>
        );
      })}
    </section>
  );
}
