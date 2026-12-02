import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  type AuthSessionState,
  type EnvironmentId,
  managedCapabilityDenial,
  type ServerConfig,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import * as Clipboard from "expo-clipboard";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { authEnvironment } from "../../state/auth";
import type { useEnvironmentAccess } from "../../state/environment-clients";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  isUnusedPairingLink,
  localPairingExpiry,
  type PairingCodeChoice,
  pairingCodeChoices,
  samePairingCodeChoice,
} from "./environmentClients.logic";

type EnvironmentAccessRead = ReturnType<typeof useEnvironmentAccess>;

const pendingPairingCodeIssue = Atom.family((_environmentId: EnvironmentId) => Atom.make(false));

function allowsPairingCodes(config: Pick<ServerConfig, "managedPolicy"> | null): boolean {
  return (
    config !== null && managedCapabilityDenial(config.managedPolicy, "remoteClients") === undefined
  );
}

/** A code issued from this view; the credential lives only in this state. */
interface IssuedPairingCode {
  readonly attempt: number;
  readonly id: string;
  readonly credential: string;
  readonly access: PairingCodeChoice["access"];
  readonly expiresAtMs: number;
  readonly transport: EnvironmentAccessRead["transport"];
  readonly grant: AuthSessionState;
  /** Set once the access list shows the code's link, so its later removal clears the code. */
  readonly listed: boolean;
  readonly copied: "copied" | "failed" | null;
}

type IssuerState =
  | { readonly kind: "closed" }
  | {
      readonly kind: "choosing";
      readonly access: PairingCodeChoice["access"];
      readonly transport: EnvironmentAccessRead["transport"];
      readonly attempt: number;
    }
  | { readonly kind: "issued"; readonly code: IssuedPairingCode };

const CLOSED: IssuerState = { kind: "closed" };

/**
 * Issues one ordinary pairing code at a time. The code is never rendered or logged; Copy code
 * is its only way out, and it is dropped once this view closes, the route or grant changes,
 * it expires, or its link leaves the unused list.
 */
export function PairingCodeIssuer(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly access: EnvironmentAccessRead;
  readonly isOnListRoute: () => boolean;
}) {
  const { environmentId, access, isOnListRoute } = props;
  const hostNow = () => toServerClock(environmentId, Date.now());
  const registry = useContext(RegistryContext);
  const sessionStateAtom = environmentSession.sessionStateAtom(environmentId);
  const configAtom = serverEnvironment.configValueAtom(environmentId);
  const session = useAtomValue(sessionStateAtom);
  const policyAllows = allowsPairingCodes(useAtomValue(configAtom));
  // Failures stay off the console because the cause can carry request details.
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
    reportDefect: false,
  });
  const pending = pendingPairingCodeIssue(environmentId);
  const issuing = useAtomValue(pending);
  // Each request gets a number; a reply counts only while its number is still the latest.
  const attempt = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a request can outlive this view; unmounting retires it so its reply is dropped
  useEffect(
    () => () => {
      attempt.current += 1;
    },
    [],
  );
  const [state, setState] = useState<IssuerState>(CLOSED);
  const choices = policyAllows ? pairingCodeChoices(session) : [];
  const readPolicyAllows = () => allowsPairingCodes(registry.get(configAtom));

  const issued = state.kind === "issued" ? state.code : null;
  const subscribeExpiry = (onChange: () => void) => {
    if (issued === null) return () => undefined;
    const timer = setTimeout(
      onChange,
      Math.min(Math.max(issued.expiresAtMs - hostNow(), 0) + 1, 2_147_483_647),
    );
    return () => clearTimeout(timer);
  };
  const getExpired = () => issued !== null && hostNow() >= issued.expiresAtMs;
  const expired = useSyncExternalStore(subscribeExpiry, getExpired, getExpired);

  const close = () => {
    attempt.current += 1;
    setState(CLOSED);
  };

  if (issued !== null) {
    const link =
      access.result._tag === "Success"
        ? access.result.value.pairingLinks.find((candidate) => candidate.id === issued.id)
        : undefined;
    const listed = link !== undefined && isUnusedPairingLink(link, hostNow());
    const stillHeld =
      !expired &&
      policyAllows &&
      issued.transport === access.transport &&
      session._tag === "Success" &&
      !session.waiting &&
      session.value === issued.grant &&
      (listed || !issued.listed);
    // Dropping the code during render keeps it from surviving even one frame past its route.
    if (!stillHeld) {
      setState(CLOSED);
      return null;
    }
    if (listed && !issued.listed) {
      setState({ kind: "issued", code: { ...issued, listed: true } });
    }
  }
  if (state.kind === "choosing" && (state.transport !== access.transport || choices.length === 0)) {
    setState(CLOSED);
    return null;
  }

  const create = (choice: PairingCodeChoice, started: number) => {
    if (started !== attempt.current || registry.get(pending) || !isOnListRoute()) return;
    const transport = access.transport;
    if (transport === null) return;
    const latest = registry.get(sessionStateAtom);
    if (latest._tag !== "Success" || !readPolicyAllows()) return;
    const offered = pairingCodeChoices(latest).find((option) => option.access === choice.access);
    if (!samePairingCodeChoice(offered, choice)) return;
    // Keep the claim while the request runs, even if this view closes.
    const release = registry.mount(pending);
    registry.set(pending, true);
    void createPairingCredential({
      environmentId,
      input: { transport, scopes: choice.scopes },
    }).then((outcome) => {
      registry.set(pending, false);
      release();
      const current = registry.get(sessionStateAtom);
      if (
        started !== attempt.current ||
        !isOnListRoute() ||
        !readPolicyAllows() ||
        current._tag !== "Success" ||
        current.waiting ||
        current.value !== latest.value
      ) {
        return;
      }
      if (outcome._tag === "Success") {
        setState({
          kind: "issued",
          code: {
            attempt: ++attempt.current,
            id: outcome.value.id,
            credential: outcome.value.credential,
            access: choice.access,
            expiresAtMs: DateTime.toEpochMillis(outcome.value.expiresAt),
            transport,
            grant: latest.value,
            listed: false,
            copied: null,
          },
        });
      } else if (!isAtomCommandInterrupted(outcome)) {
        Dialog.alert("Could not create a pairing code", "Check the list and try again.");
      }
    });
  };

  const copy = async (code: IssuedPairingCode) => {
    if (attempt.current !== code.attempt) return;
    const currentGrant = registry.get(sessionStateAtom);
    const currentAccess = registry.get(access.atom);
    const now = hostNow();
    if (
      !isOnListRoute() ||
      !readPolicyAllows() ||
      currentGrant._tag !== "Success" ||
      currentGrant.waiting ||
      currentGrant.value !== code.grant ||
      now >= code.expiresAtMs ||
      currentAccess._tag !== "Success" ||
      !currentAccess.value.pairingLinks.some(
        (link) => link.id === code.id && isUnusedPairingLink(link, now),
      )
    ) {
      close();
      return;
    }
    const copied = await Clipboard.setStringAsync(code.credential, {
      android: { isSensitive: true },
      ios: { expiresAt: new Date(code.expiresAtMs - toServerClock(environmentId, 0)) },
    }).catch(() => false);
    setState((current) =>
      current.kind === "issued" && current.code.id === code.id
        ? { kind: "issued", code: { ...current.code, copied: copied ? "copied" : "failed" } }
        : current,
    );
  };

  if (issued !== null) {
    return (
      <View className="gap-3 px-4 py-3">
        <View accessible className="gap-1">
          <Text className="text-base text-foreground">
            {issued.listed
              ? `${issued.access} pairing code ready`
              : "Waiting for the environment to confirm the code…"}
          </Text>
          <Text className="text-sm text-foreground-muted">
            Expires {localPairingExpiry(issued.expiresAtMs, toServerClock(environmentId, 0))}
          </Text>
        </View>
        <Text className="text-sm text-foreground-muted">
          On the new device, open Add environment and enter this code with an address of{" "}
          {props.environmentLabel} that device can reach.
        </Text>
        <View className="flex-row flex-wrap items-center gap-3">
          <Button
            label="Copy code"
            accessibilityLabel="Copy pairing code"
            icon="doc.on.doc"
            tone="primary"
            disabled={!issued.listed}
            onPress={() => void copy(issued)}
          />
          <Button label="Done" tone="secondary" onPress={close} />
          {issued.copied === null ? null : (
            <Text
              className={
                issued.copied === "copied"
                  ? "text-sm text-foreground-muted"
                  : "text-sm text-danger-foreground"
              }
            >
              {issued.copied === "copied" ? "Copied" : "Could not copy the code"}
            </Text>
          )}
        </View>
      </View>
    );
  }

  if (choices.length === 0) return null;
  if (state.kind !== "choosing") {
    return (
      <ListActionRow
        icon="plus"
        label="Create pairing code"
        onPress={() =>
          setState({
            kind: "choosing",
            access: "View only",
            transport: access.transport,
            attempt: ++attempt.current,
          })
        }
      />
    );
  }
  const selected = choices.find((choice) => choice.access === state.access) ?? choices[0];
  if (selected === undefined) return null;
  return (
    <>
      {choices.map((choice, index) => (
        <ListChoiceRow
          key={choice.access}
          label={choice.access}
          description={choice.description}
          selected={choice.access === selected.access}
          separated={index > 0}
          disabled={issuing}
          onPress={() => setState({ ...state, access: choice.access })}
        />
      ))}
      <View className="flex-row flex-wrap items-center gap-3 px-4 py-3">
        <Button
          label="Create code"
          tone="primary"
          loading={issuing}
          onPress={() => create(selected, state.attempt)}
        />
        <Button label="Cancel" tone="text" onPress={close} />
      </View>
    </>
  );
}
