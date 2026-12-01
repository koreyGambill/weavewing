import { useIsFocused } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { useState, useSyncExternalStore } from "react";
import { View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { StatusPill } from "../../components/StatusPill";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { useEnvironmentClientSessions } from "../../state/environment-clients";
import { connectionTone } from "../connection/connectionTone";
import { SettingsSection } from "./components/SettingsSection";
import {
  CLIENT_ROW_LIMIT,
  type EnvironmentClientRow,
  clientSessionExpiry,
  environmentClientsView,
} from "./environmentClients.logic";

/** Who holds a session on this environment, read while the section is open. */
export function EnvironmentClientsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
}) {
  const [open, setOpen] = useState(false);
  const focused = useIsFocused();
  return (
    <SettingsSection title="Clients with access">
      <SettingsActionRow
        icon="person.2"
        label={open ? "Hide clients" : "Show clients"}
        onPress={() => setOpen((value) => !value)}
      />
      {open && focused ? (
        props.connected ? (
          <EnvironmentClients environmentId={props.environmentId} />
        ) : (
          <Note text="Connect this environment to see its clients." />
        )
      ) : null}
    </SettingsSection>
  );
}

function EnvironmentClients({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [showAll, setShowAll] = useState(false);
  const { result, refresh } = useEnvironmentClientSessions(environmentId);
  const view = environmentClientsView(result);

  switch (view.kind) {
    case "denied":
      return <Note text="This connection does not have permission to see who has access." />;
    case "loading":
      return <Note text="Loading clients…" />;
    case "empty":
      return <Note text="No clients have access." />;
    case "failed":
      return (
        <>
          <View className="px-4 py-3">
            <Text className="text-sm text-danger-foreground">Could not load clients.</Text>
          </View>
          <SettingsActionRow icon="arrow.clockwise" label="Try again" onPress={refresh} />
        </>
      );
    case "list": {
      const shown = showAll ? view.rows : view.rows.slice(0, CLIENT_ROW_LIMIT);
      return (
        <>
          {shown.map((row) => (
            <ClientRow key={row.key} row={row} />
          ))}
          {shown.length < view.rows.length ? (
            <SettingsActionRow
              icon="ellipsis"
              label={`Show all ${view.rows.length} clients`}
              onPress={() => setShowAll(true)}
            />
          ) : null}
        </>
      );
    }
  }
}

function Note({ text }: { readonly text: string }) {
  return (
    <View className="px-4 py-3">
      <Text className="text-sm text-foreground-muted">{text}</Text>
    </View>
  );
}

function ClientRow({ row }: { readonly row: EnvironmentClientRow }) {
  return (
    <View accessible className="min-h-14 gap-1 px-4 py-3">
      <View className="flex-row flex-wrap items-center gap-2">
        <Text className="shrink text-base text-foreground">{row.label}</Text>
        {row.current ? (
          <StatusPill {...connectionTone("connected")} label="This device" size="compact" />
        ) : null}
      </View>
      <Text className="text-sm text-foreground-muted">
        {row.connected ? (
          "Connected now"
        ) : row.lastConnectedAt === null ? (
          "Never connected"
        ) : (
          <>
            Last connected <RelativeTime timestamp={row.lastConnectedAt} /> ago
          </>
        )}
        <ClientExpiry expiresAtMs={row.expiresAtMs} />
      </Text>
    </View>
  );
}

function ClientExpiry({ expiresAtMs }: { readonly expiresAtMs: number }) {
  const subscribe = (onChange: () => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const { nextChangeInMs } = clientSessionExpiry(expiresAtMs, Date.now());
      if (nextChangeInMs === null) return;
      timer = setTimeout(
        () => {
          onChange();
          schedule();
        },
        Math.min(nextChangeInMs, 2_147_483_647),
      );
    };
    schedule();
    return () => clearTimeout(timer);
  };
  const getSnapshot = () => clientSessionExpiry(expiresAtMs, Date.now()).label;
  const label = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return label ? ` · ${label}` : null;
}
