import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  type AuthSessionState,
  type EnvironmentId,
  sessionGrantsScope,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
  useEnvironmentAccess,
} from "../../state/environment-clients";
import { environmentSession } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { connectionTone } from "../connection/connectionTone";
import { SettingsSection } from "./components/SettingsSection";
import { PairingCodeIssuer } from "./PairingCodeIssuer";
import {
  CLIENT_ROW_LIMIT,
  type EnvironmentClientRow,
  type EnvironmentPairingLinkRow,
  clientSessionExpiry,
  environmentClientsView,
  environmentPairingLinkRows,
  canSignOutOtherClients,
  isUnusedPairingLink,
  msUntilNextPairingLinkExpiry,
  localPairingExpiry,
  pairingLinksExpiredThrough,
} from "./environmentClients.logic";

/** Who holds a session on this environment and its unused pairing links, read while open. */
export function EnvironmentClientsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly connected: boolean;
  readonly requireConnectDeviceApproval?: boolean | undefined;
}) {
  const [open, setOpen] = useState(false);
  const focused = useIsFocused();
  const toggle = (
    <SettingsActionRow
      icon="person.2"
      label={open ? "Hide clients and links" : "Show clients and links"}
      onPress={() => setOpen((value) => !value)}
    />
  );
  if (open && focused && props.connected) {
    return (
      <EnvironmentAccess
        environmentId={props.environmentId}
        environmentLabel={props.environmentLabel}
        toggle={toggle}
        requireConnectDeviceApproval={props.requireConnectDeviceApproval}
      />
    );
  }
  return (
    <SettingsSection title="Clients with access">
      {toggle}
      {open && focused ? (
        <Note text="Connect this environment to see its clients and pairing links." />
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

/** One client revoke or sign-out of everyone else per environment, holding its target. */
const pendingClientRevoke = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<string | null>(null),
);
const EVERYONE_ELSE = "everyone-else";
const pendingPairingLinkRevoke = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<string | null>(null),
);

type EnvironmentAccessRead = ReturnType<typeof useEnvironmentAccess>;

interface AccessListProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly access: EnvironmentAccessRead;
  readonly canRevoke: boolean;
  readonly requireConnectDeviceApproval?: boolean | undefined;
}

/** One access read shared by both lists while the section is open. */
function EnvironmentAccess(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly toggle: ReactNode;
  readonly requireConnectDeviceApproval?: boolean | undefined;
}) {
  const access = useEnvironmentAccess(props.environmentId);
  const canRevoke = useAtomValue(
    environmentSession.sessionStateAtom(props.environmentId),
    grantsAccessWrite,
  );
  const listProps = {
    environmentId: props.environmentId,
    environmentLabel: props.environmentLabel,
    access,
    canRevoke,
    requireConnectDeviceApproval: props.requireConnectDeviceApproval,
  };
  return (
    <>
      <SettingsSection title="Clients with access">
        {props.toggle}
        <EnvironmentClients {...listProps} />
      </SettingsSection>
      {access.result._tag === "Success" ? (
        <SettingsSection title="Unused pairing links">
          <EnvironmentPairingLinks {...listProps} />
        </SettingsSection>
      ) : null}
    </>
  );
}

interface RevokeRequest<Target extends string, A> {
  readonly title: string;
  readonly message: string;
  /** Defaults to "Revoke". */
  readonly confirmText?: string;
  /** The exact live target, or undefined when it may no longer be revoked from here. */
  readonly target: () => Target | undefined;
  readonly send: (target: Target) => Promise<A>;
  /** Runs only while this confirmation's list is still on the route that sent it. */
  readonly settled: (outcome: A) => void;
}

/** Whether the screen is focused and still connected on the transport that loaded the list. */
function useIsOnListRoute(
  environmentId: EnvironmentId,
  transport: EnvironmentAccessRead["transport"],
) {
  const registry = useContext(RegistryContext);
  const navigation = useNavigation();
  return () =>
    navigation.isFocused() &&
    transport !== null &&
    connectedTransport(registry.get(environmentClientsConnectionAtom(environmentId))) === transport;
}

/**
 * A native confirmation that sends at most once, only while it is the list's latest one, and
 * only on the focused screen and transport that loaded the list. `pending` holds the running
 * target per environment, so it outlives a remount of the list.
 */
function useRevokeConfirmation(
  environmentId: EnvironmentId,
  transport: EnvironmentAccessRead["transport"],
  pending: Atom.Writable<string | null>,
) {
  const registry = useContext(RegistryContext);
  // Each confirmation gets a number; only the latest one shown may send.
  const confirmation = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a native confirmation can outlive this list; unmounting retires it so its button sends nothing
  useEffect(
    () => () => {
      confirmation.current += 1;
    },
    [],
  );
  const isOnListRoute = useIsOnListRoute(environmentId, transport);

  return <Target extends string, A>(request: RevokeRequest<Target, A>) => {
    if (registry.get(pending) !== null) return;
    const presented = ++confirmation.current;
    Dialog.confirm({
      title: request.title,
      message: request.message,
      confirmText: request.confirmText ?? "Revoke",
      destructive: true,
      onCancel: () => {
        if (presented === confirmation.current) confirmation.current += 1;
      },
      onConfirm: () => {
        if (presented !== confirmation.current || registry.get(pending) !== null) return;
        confirmation.current += 1;
        if (!isOnListRoute()) return;
        const target = request.target();
        if (target === undefined) return;
        // Keep the claim while the request runs, even if the list closes.
        const release = registry.mount(pending);
        registry.set(pending, target);
        void request.send(target).then((outcome) => {
          registry.set(pending, null);
          release();
          if (confirmation.current !== presented + 1 || !isOnListRoute()) return;
          request.settled(outcome);
        });
      },
    });
  };
}

function EnvironmentClients(props: AccessListProps) {
  const { environmentId, access } = props;
  const [showAll, setShowAll] = useState(false);
  const registry = useContext(RegistryContext);
  const view = environmentClientsView(
    AsyncResult.map(access.result, (snapshot) => snapshot.clientSessions),
  );
  const sessionStateAtom = environmentSession.sessionStateAtom(environmentId);
  // Failures stay off the console because the cause can carry request details.
  const revokeClient = useAtomCommand(authEnvironment.revokeClient, {
    reportFailure: false,
    reportDefect: false,
  });
  const revokeOtherClients = useAtomCommand(authEnvironment.revokeOtherClients, {
    reportFailure: false,
    reportDefect: false,
  });
  const pending = pendingClientRevoke(environmentId);
  const revoking = useAtomValue(pending);
  const confirmRevoke = useRevokeConfirmation(environmentId, access.transport, pending);

  const requestRevoke = (row: EnvironmentClientRow) =>
    confirmRevoke({
      title: `Revoke ${row.label}?`,
      message: `${row.label} (${clientStatus(row)}) loses access to ${props.environmentLabel} and must pair again to reconnect.`,
      target: () => {
        if (!grantsAccessWrite(registry.get(sessionStateAtom))) return undefined;
        const latest = registry.get(access.atom);
        return latest._tag === "Success"
          ? latest.value.clientSessions.find(
              (session) => session.sessionId === row.key && !session.current,
            )?.sessionId
          : undefined;
      },
      send: (sessionId) => revokeClient({ environmentId, input: { sessionId } }),
      settled: (outcome) => {
        if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome)) {
          Dialog.alert("Could not revoke access", "Check the client list and try again.");
        } else if (outcome._tag === "Success" && !outcome.value.revoked) {
          access.refresh();
        }
      },
    });

  const { transport } = access;
  const approvalMessage =
    props.requireConnectDeviceApproval === true
      ? "Device approval is on. Other T3 Connect devices need approval to sign in again."
      : props.requireConnectDeviceApproval === false
        ? "Device approval is off. T3 Connect devices can sign in again on their own. To prevent that, turn on Require approval for new devices on the host first."
        : "Check Require approval for new devices on the host. T3 Connect devices can sign in again on their own when approval is off.";
  const requestSignOut =
    props.canRevoke && transport !== null
      ? () =>
          confirmRevoke({
            title: "Sign out everyone else?",
            message: `Every other client is signed out of ${props.environmentLabel}. This device stays signed in. Other T3 Connect devices lose trust. Pending requests from other devices are canceled.\n\nOrdinary unused pairing links still work. ${approvalMessage}`,
            confirmText: "Sign out",
            target: () => {
              if (!grantsAccessWrite(registry.get(sessionStateAtom))) return undefined;
              const latest = registry.get(access.atom);
              return latest._tag === "Success" && canSignOutOtherClients(latest.value)
                ? EVERYONE_ELSE
                : undefined;
            },
            send: () => revokeOtherClients({ environmentId, input: { transport } }),
            settled: (outcome) => {
              if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome)) {
                Dialog.alert(
                  "Could not sign out the other clients",
                  "Check the client list and try again.",
                );
              } else if (outcome._tag === "Success" && outcome.value === 0) {
                access.refresh();
              }
            },
          })
      : undefined;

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
          <SettingsActionRow icon="arrow.clockwise" label="Try again" onPress={access.refresh} />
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
              onRevoke={props.canRevoke && !row.current ? () => requestRevoke(row) : undefined}
            />
          ))}
          {shown.length < view.rows.length ? (
            <SettingsActionRow
              icon="ellipsis"
              label={`Show all ${view.rows.length} clients`}
              onPress={() => setShowAll(true)}
            />
          ) : null}
          {requestSignOut &&
          access.result._tag === "Success" &&
          canSignOutOtherClients(access.result.value) ? (
            <SettingsActionRow
              label="Sign out everyone else…"
              tone="danger"
              loading={revoking === EVERYONE_ELSE}
              disabled={revoking !== null}
              onPress={requestSignOut}
            />
          ) : null}
        </>
      );
    }
  }
}

function EnvironmentPairingLinks(props: AccessListProps) {
  const { environmentId, access } = props;
  const registry = useContext(RegistryContext);
  const sessionStateAtom = environmentSession.sessionStateAtom(environmentId);
  const revokePairingLink = useAtomCommand(authEnvironment.revokePairingLink, {
    reportFailure: false,
    reportDefect: false,
  });
  const isOnListRoute = useIsOnListRoute(environmentId, access.transport);
  const pending = pendingPairingLinkRevoke(environmentId);
  const revoking = useAtomValue(pending);
  const confirmRevoke = useRevokeConfirmation(environmentId, access.transport, pending);
  const links = access.result._tag === "Success" ? access.result.value.pairingLinks : [];
  const hostNow = () => toServerClock(environmentId, Date.now());

  // The server may not announce an expiry, so the list drops a link when its time passes.
  const subscribe = (onChange: () => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const delayMs = msUntilNextPairingLinkExpiry(links, hostNow());
      if (delayMs === null) return;
      timer = setTimeout(
        () => {
          onChange();
          schedule();
        },
        Math.min(delayMs + 1, 2_147_483_647),
      );
    };
    schedule();
    return () => clearTimeout(timer);
  };
  const getExpiredThrough = () => pairingLinksExpiredThrough(links, hostNow());
  const expiredThrough = useSyncExternalStore(subscribe, getExpiredThrough, getExpiredThrough);
  const rows = environmentPairingLinkRows(links, expiredThrough);
  const clockOffsetMs = toServerClock(environmentId, 0);

  const requestRevoke = (row: EnvironmentPairingLinkRow) =>
    confirmRevoke({
      title: "Revoke this pairing link?",
      message: `This ${row.access.toLowerCase()} link to ${props.environmentLabel} was created ${relativeTime(row.createdAt, hostNow())} ago. Nobody can pair with it after you revoke it; devices that already paired keep their access.`,
      target: () => {
        if (!grantsAccessWrite(registry.get(sessionStateAtom))) return undefined;
        const latest = registry.get(access.atom);
        const link =
          latest._tag === "Success"
            ? latest.value.pairingLinks.find((candidate) => candidate.id === row.key)
            : undefined;
        return link !== undefined && isUnusedPairingLink(link, hostNow()) ? link.id : undefined;
      },
      send: (id) => revokePairingLink({ environmentId, input: { id } }),
      settled: (outcome) => {
        if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome)) {
          Dialog.alert("Could not revoke the pairing link", "Check the list and try again.");
        } else if (outcome._tag === "Success" && !outcome.value.revoked) {
          access.refresh();
        }
      },
    });

  return (
    <>
      <PairingCodeIssuer
        key={environmentId}
        environmentId={environmentId}
        environmentLabel={props.environmentLabel}
        access={access}
        isOnListRoute={isOnListRoute}
      />
      {rows.length === 0 ? <Note text="No unused pairing links." /> : null}
      {rows.map((row) => (
        <PairingLinkRow
          key={row.key}
          row={row}
          clockOffsetMs={clockOffsetMs}
          revoking={revoking === row.key}
          busy={revoking !== null}
          onRevoke={props.canRevoke ? () => requestRevoke(row) : undefined}
        />
      ))}
    </>
  );
}

function Note({ text }: { readonly text: string }) {
  return (
    <View className="px-4 py-3">
      <Text className="text-sm text-foreground-muted">{text}</Text>
    </View>
  );
}

function RevokeButton(props: {
  readonly accessibilityLabel: string;
  readonly revoking: boolean;
  readonly busy: boolean;
  readonly onRevoke: (() => void) | undefined;
}) {
  return props.onRevoke ? (
    <Button
      label="Revoke"
      accessibilityLabel={props.accessibilityLabel}
      tone="text"
      loading={props.revoking}
      disabled={props.busy}
      onPress={props.onRevoke}
    />
  ) : null;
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
          <ExpiryLabel expiresAtMs={row.expiresAtMs} />
        </Text>
      </View>
      <RevokeButton
        accessibilityLabel={`Revoke ${row.label}`}
        revoking={props.revoking}
        busy={props.busy}
        onRevoke={props.onRevoke}
      />
    </View>
  );
}

function PairingLinkRow(props: {
  readonly row: EnvironmentPairingLinkRow;
  readonly clockOffsetMs: number;
  readonly revoking: boolean;
  readonly busy: boolean;
  readonly onRevoke: (() => void) | undefined;
}) {
  const { row } = props;
  const createdAt = new Date(Date.parse(row.createdAt) - props.clockOffsetMs).toISOString();
  const expiresAt = localPairingExpiry(row.expiresAtMs, props.clockOffsetMs);
  return (
    <View className="min-h-14 flex-row items-center gap-3 px-4 py-3">
      <View accessible className="min-w-0 flex-1 gap-1">
        <Text className="text-base text-foreground">{row.access}</Text>
        <Text className="text-sm text-foreground-muted">
          Created <RelativeTime timestamp={createdAt} /> ago · Expires {expiresAt}
        </Text>
      </View>
      <RevokeButton
        accessibilityLabel={`Revoke ${row.access} pairing link`}
        revoking={props.revoking}
        busy={props.busy}
        onRevoke={props.onRevoke}
      />
    </View>
  );
}

function ExpiryLabel({ expiresAtMs }: { readonly expiresAtMs: number }) {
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
