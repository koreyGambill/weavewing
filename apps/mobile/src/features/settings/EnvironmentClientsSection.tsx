import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  type AuthSessionState,
  type EnvironmentId,
  sessionGrantsScope,
} from "@t3tools/contracts";
import { Atom, type AsyncResult } from "effect/reactivity";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { StatusPill } from "../../components/StatusPill";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { relativeTime } from "../../lib/time";
import { authEnvironment } from "../../state/auth";
import {
  connectedTransport,
  environmentClientsConnectionAtom,
  useEnvironmentClientSessions,
} from "../../state/environment-clients";
import { environmentSession } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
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
  readonly environmentLabel: string;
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
          <EnvironmentClients
            environmentId={props.environmentId}
            environmentLabel={props.environmentLabel}
          />
        ) : (
          <Note text="Connect this environment to see its clients." />
        )
      ) : null}
    </SettingsSection>
  );
}

// A revalidating answer may still be the previous route's, so only a settled one counts.
function grantsAccessWrite(result: AsyncResult.AsyncResult<AuthSessionState, unknown>) {
  return (
    result._tag === "Success" &&
    !result.waiting &&
    sessionGrantsScope(result.value, AuthAccessWriteScope)
  );
}

function clientStatus(row: EnvironmentClientRow): string {
  if (row.connected) return "Connected now";
  if (row.lastConnectedAt === null) return "Never connected";
  return `Last connected ${relativeTime(row.lastConnectedAt)} ago`;
}

const pendingClientRevoke = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<string | null>(null),
);

function EnvironmentClients(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const { environmentId } = props;
  const [showAll, setShowAll] = useState(false);
  const registry = useContext(RegistryContext);
  const navigation = useNavigation();
  const { atom, transport, result, refresh } = useEnvironmentClientSessions(environmentId);
  const view = environmentClientsView(result);
  const sessionStateAtom = environmentSession.sessionStateAtom(environmentId);
  const canRevoke = useAtomValue(sessionStateAtom, grantsAccessWrite);
  // Failures stay off the console because the cause can carry request details.
  const revokeClient = useAtomCommand(authEnvironment.revokeClient, {
    reportFailure: false,
    reportDefect: false,
  });
  const pending = pendingClientRevoke(environmentId);
  const revoking = useAtomValue(pending);
  // Each confirmation gets a number; only the latest one shown may send.
  const confirmation = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a native confirmation can outlive this list; unmounting retires it so its button sends nothing
  useEffect(
    () => () => {
      confirmation.current += 1;
    },
    [],
  );

  const requestRevoke = (row: EnvironmentClientRow) => {
    if (registry.get(pending) !== null) return;
    const presented = ++confirmation.current;
    const isOnListRoute = () =>
      navigation.isFocused() &&
      transport !== null &&
      connectedTransport(registry.get(environmentClientsConnectionAtom(environmentId))) ===
        transport;
    Dialog.confirm({
      title: `Revoke ${row.label}?`,
      message: `${row.label} (${clientStatus(row)}) loses access to ${props.environmentLabel} and must pair again to reconnect.`,
      confirmText: "Revoke",
      destructive: true,
      onCancel: () => {
        if (presented === confirmation.current) confirmation.current += 1;
      },
      onConfirm: () => {
        if (presented !== confirmation.current || registry.get(pending) !== null) return;
        confirmation.current += 1;
        if (!isOnListRoute() || !grantsAccessWrite(registry.get(sessionStateAtom))) return;
        const latest = registry.get(atom);
        const target =
          latest._tag === "Success"
            ? latest.value.find((session) => session.sessionId === row.key && !session.current)
            : undefined;
        if (target === undefined) return;
        // Keep the claim while the request runs, even if the list closes.
        const release = registry.mount(pending);
        registry.set(pending, target.sessionId);
        void revokeClient({ environmentId, input: { sessionId: target.sessionId } }).then(
          (outcome) => {
            registry.set(pending, null);
            release();
            if (confirmation.current !== presented + 1 || !isOnListRoute()) return;
            if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome)) {
              Dialog.alert("Could not revoke access", "Check the client list and try again.");
            } else if (outcome._tag === "Success" && !outcome.value.revoked) {
              refresh();
            }
          },
        );
      },
    });
  };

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
            <ClientRow
              key={row.key}
              row={row}
              revoking={revoking === row.key}
              busy={revoking !== null}
              onRevoke={canRevoke && !row.current ? () => requestRevoke(row) : undefined}
            />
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

function ClientRow(props: {
  readonly row: EnvironmentClientRow;
  readonly revoking: boolean;
  readonly busy: boolean;
  readonly onRevoke: (() => void) | undefined;
}) {
  const { row } = props;
  return (
    <View className="min-h-14 flex-row items-center gap-3 px-4 py-3">
      <View accessible className="min-w-0 flex-1 gap-1">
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
      {props.onRevoke ? (
        <Button
          label="Revoke"
          accessibilityLabel={`Revoke ${row.label}`}
          tone="text"
          loading={props.revoking}
          disabled={props.busy}
          onPress={props.onRevoke}
        />
      ) : null}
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
