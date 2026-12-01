import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { AuthAccessReadScope, type EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState } from "react";
import { View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { StatusPill } from "../../components/StatusPill";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { authEnvironment } from "../../state/auth";
import {
  environmentSession,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { connectionTone } from "../connection/connectionTone";
import { SettingsSection } from "./components/SettingsSection";
import {
  CLIENT_ROW_LIMIT,
  type EnvironmentClientRow,
  environmentClientsView,
} from "./environmentClients.logic";

const CLOSED_ACCESS_ATOM = Atom.make(AsyncResult.initial<never, never>()).pipe(
  Atom.withLabel("mobile-environment-clients:closed"),
);

/** Who holds a session on this environment, read while the section is open. */
export function EnvironmentClientsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <SettingsSection title="Clients with access">
      <SettingsActionRow
        icon="person.2"
        label={open ? "Hide clients" : "Show clients"}
        onPress={() => setOpen((value) => !value)}
      />
      {open ? <EnvironmentClients {...props} /> : null}
    </SettingsSection>
  );
}

function EnvironmentClients({
  environmentId,
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  // Expiry is shown in whole days, so the time the section opened is precise enough.
  const [nowMs] = useState(Date.now);
  const canRead = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const denied = useEnvironmentScopeDenied(environmentId, AuthAccessReadScope);
  const sessionAtom = environmentSession.sessionStateAtom(environmentId);
  const sessionFailed = useAtomValue(sessionAtom, AsyncResult.isFailure);
  const refreshSession = useAtomRefresh(sessionAtom);
  // Read only while this route's session may read access; the idle stream's last value stays unread.
  const accessAtom =
    connected && canRead
      ? authEnvironment.accessChanges({ environmentId, input: null })
      : CLOSED_ACCESS_ATOM;
  const result = useAtomValue(accessAtom);
  const refreshAccess = useAtomRefresh(accessAtom);
  const view = environmentClientsView({
    connected,
    canRead,
    denied,
    sessionFailed,
    result,
    nowMs,
  });

  switch (view.kind) {
    case "disconnected":
      return <Note text="Connect this environment to see its clients." />;
    case "checking":
      return <Note text="Checking this connection's permissions…" />;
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
            <Text className="text-sm text-danger-foreground">
              {view.retry === "session"
                ? "Could not check this connection's permissions."
                : "Could not load clients."}
            </Text>
          </View>
          <SettingsActionRow
            icon="arrow.clockwise"
            label="Try again"
            onPress={view.retry === "session" ? refreshSession : refreshAccess}
          />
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
        {row.expiry ? ` · ${row.expiry}` : null}
      </Text>
    </View>
  );
}
