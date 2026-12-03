import { uuidv4 } from "../../lib/uuid";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomValue } from "@effect/atom-react";
import { contextCarryLabel } from "@t3tools/client-runtime/handoff";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  conversationOnlyReason,
  handoffResultSummary,
  linkContextCarryNote,
  linkConversationOnlyReason,
} from "@t3tools/client-runtime/thread-transfer";
import {
  CommandId,
  type EnvironmentId,
  type OrchestrationV2ContextCarry,
  type ScopedThreadRef,
  type ThreadHandoffResult,
} from "@t3tools/contracts";
import { formatContextWindowTokens } from "@t3tools/shared/usageFormat";
import { Atom } from "effect/reactivity";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { FitSheet } from "../../components/ui/FitSheet";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Menu } from "../../components/ui/Menu";
import { Sheet } from "../../components/ui/Sheet";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig, useThreadShell } from "../../state/entities";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { createInboxDismissal } from "../inbox/inboxDismissal";
import { contextCarryFromMenuAction, contextCarryMenuActions } from "./context-carry";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

const handoffThreadAtom = Atom.make<ScopedThreadRef | null>(null).pipe(Atom.keepAlive);
const noPermissionAtom = Atom.make(false);

export function useCanHandoffThread(environmentId: EnvironmentId | null) {
  const config = useEnvironmentServerConfig(environmentId);
  const permitted = useAtomValue(
    environmentId === null
      ? noPermissionAtom
      : orchestrationEnvironment.v2.dispatchCommand.permissionAtom(environmentId, {
          type: "thread.transfer",
        }),
  );
  return (
    permitted &&
    offersLinkedEnvironments(config ?? undefined) &&
    config?.environment.capabilities.threadHandoff === true
  );
}

export function openThreadHandoff(thread: ScopedThreadRef) {
  appAtomRegistry.set(handoffThreadAtom, thread);
}

export function ThreadHandoffSheetHost({ thread }: { readonly thread: ScopedThreadRef }) {
  const selected = useAtomValue(handoffThreadAtom);
  return selected?.environmentId === thread.environmentId &&
    selected.threadId === thread.threadId ? (
    <ThreadHandoffSheet thread={thread} />
  ) : null;
}

function ThreadHandoffSheet({ thread }: { readonly thread: ScopedThreadRef }) {
  const links = useEnvironmentQuery(
    peerLinkEnvironment.list({ environmentId: thread.environmentId, input: {} }),
  );
  const move = useAtomCommand(orchestrationEnvironment.v2.dispatchCommand, {
    reportFailure: false,
  });
  const openThread = useOpenLinkedThread();
  const [result, setResult] = useState<ThreadHandoffResult | null>(null);
  const [pending, setPending] = useState<EnvironmentId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  // The destination refused the files; the user decides whether the conversation goes alone.
  const [conversationOnly, setConversationOnly] = useState<{
    readonly destination: EnvironmentId;
    readonly label: string;
    readonly reason: string;
  } | null>(null);
  const shell = useThreadShell(thread);
  // The source server sends the files, so an older one carries only the conversation.
  const capabilities = useEnvironmentServerConfig(thread.environmentId)?.environment.capabilities;
  const carriesFiles = capabilities?.threadHandoffWorkspace === true;
  const carriesSessions = carriesFiles && capabilities?.threadHandoffNativeSessions !== undefined;
  const carriesMoves = capabilities?.contextCarryMoves === true;
  const summaryAvailable = capabilities?.contextCarrySummary === true;
  const [carrySession, setCarrySession] = useState(true);
  const [contextCarry, setContextCarry] = useState<OrchestrationV2ContextCarry>({ mode: "whole" });
  const effectiveContextCarry: OrchestrationV2ContextCarry =
    contextCarry.mode === "summary" && !summaryAvailable ? { mode: "whole" } : contextCarry;
  const carryLabel = contextCarryLabel(effectiveContextCarry);
  const carryDescription =
    effectiveContextCarry.mode === "whole"
      ? "When a Claude or Codex session can travel with the files, it resumes there with its tool calls (its transcript can hold secrets the agent read, and goes only to your linked machine). Otherwise the destination carries the full saved conversation as text."
      : effectiveContextCarry.mode === "messages"
        ? "The provider session stays on this machine. The destination carries messages first on its first turn there."
        : effectiveContextCarry.mode === "summary"
          ? "The provider session stays on this machine. The destination writes and carries a summary on its first turn there."
          : `The provider session stays on this machine. The destination carries the last ${formatContextWindowTokens(effectiveContextCarry.tokens)} tokens on its first turn there.`;
  // Both handoffs refuse a queued message, so it is named instead of offering a stop.
  const queued = shell?.hasQueuedRun === true;
  const stopFirst = !queued && shell?.workInFlight === true;
  const [dismissal] = useState(createInboxDismissal);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the native dismissal fallback when the sheet unmounts
  useEffect(() => dismissal.dispose, [dismissal]);
  const { presentation } = useEnvironmentPresentation(result?.environmentId ?? null);
  const connected = presentation?.connection.phase === "connected";
  const targets =
    links.data?.links.filter(
      (link) => link.access !== "read-only" && link.status === "reachable",
    ) ?? [];
  const completeDismissal = () => {
    appAtomRegistry.set(handoffThreadAtom, null);
    if (opening && result !== null) openThread(result);
  };

  const submit = async (destination: EnvironmentId, label: string, withoutFiles: boolean) => {
    setPending(destination);
    setError(null);
    setConversationOnly(null);
    const outcome = await move({
      environmentId: thread.environmentId,
      input: {
        type: "thread.transfer",
        commandId: CommandId.make(uuidv4()),
        threadId: thread.threadId,
        destination,
        ...(stopFirst && { stopFirst }),
        ...(withoutFiles && { workspace: "skip" as const }),
        ...(carriesMoves
          ? { contextCarry: effectiveContextCarry }
          : carriesSessions && !carrySession
            ? { nativeSession: "skip" as const }
            : {}),
      },
    });
    if (outcome._tag === "Success") {
      if (outcome.value.continuation) setResult(outcome.value.continuation);
      else setError("The server did not return a destination thread.");
    } else {
      const cause = squashAtomCommandFailure(outcome);
      const reason = conversationOnlyReason(cause);
      if (reason !== null) setConversationOnly({ destination, label, reason });
      else setError(cause instanceof Error ? cause.message : "The handoff failed. Try again.");
    }
    setPending(null);
  };

  return (
    <Sheet
      title={result ? "Conversation handed off" : "Continue on another machine"}
      open={!opening}
      onClose={() => dismissal.complete(completeDismissal)}
    >
      <FitSheet header={null} contentContainerClassName="px-5 pb-5 pt-2">
        <View className="gap-3">
          <Text>
            {result
              ? handoffResultSummary(
                  result,
                  presentation?.entry.target.label ?? result.environmentLabel,
                )
              : `Choose a linked machine. The branch, uncommitted edits and evidence folders go with the conversation over a full-access link, and a machine without this project adds it first, cloning the repository if needed. Attachments stay here.${queued ? " This thread has a queued message. Send or remove it first." : stopFirst ? " This thread is still working, so it stops first." : ""}`}
          </Text>
          {result ? (
            connected ? (
              <Button
                label="Open destination thread"
                onPress={() => {
                  setOpening(true);
                  dismissal.arm(() => {
                    appAtomRegistry.set(handoffThreadAtom, null);
                    openThread(result);
                  });
                }}
              />
            ) : (
              <Text>Pair this client with the other machine to open the thread.</Text>
            )
          ) : (
            <>
              {links.error && <Text>{links.error}</Text>}
              {links.data === null && links.error === null && (
                <Text>Checking linked machines…</Text>
              )}
              {links.data !== null && targets.length === 0 && (
                <Text>Add a reachable link with write access in Settings → Environments.</Text>
              )}
              {carriesMoves && conversationOnly === null && targets.length > 0 && (
                <View className="gap-1.5">
                  <View className="flex-row items-center justify-between gap-3">
                    <Text className="text-sm font-medium text-foreground">Context carry</Text>
                    <Menu
                      title="Context carry"
                      actions={contextCarryMenuActions(effectiveContextCarry, { summaryAvailable })}
                      onPressAction={({ nativeEvent }) => {
                        if (pending !== null) return;
                        const picked = contextCarryFromMenuAction(nativeEvent.event, {
                          summaryAvailable,
                        });
                        if (picked !== null) {
                          setContextCarry(picked.carry ?? { mode: "whole" });
                        }
                      }}
                    >
                      <Pressable
                        disabled={pending !== null}
                        accessibilityRole="button"
                        accessibilityLabel={`Context carry, ${carryLabel}`}
                        accessibilityHint="Chooses how much conversation context moves to the other machine"
                        hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
                      >
                        <Chip label={carryLabel} trailingIcon="chevron.down" size="small" />
                      </Pressable>
                    </Menu>
                  </View>
                  <Text className="text-xs text-foreground-muted">{carryDescription}</Text>
                </View>
              )}
              {!carriesMoves &&
                carriesSessions &&
                conversationOnly === null &&
                targets.length > 0 && (
                  <ListToggleRow
                    label="Carry provider session"
                    description="A Claude or Codex session resumes there with its tool calls. Its transcript can hold secrets the agent read, and goes only to your linked machine."
                    value={carrySession}
                    disabled={pending !== null}
                    onValueChange={setCarrySession}
                  />
                )}
              {conversationOnly === null ? (
                targets.map((link) => {
                  const reason = linkConversationOnlyReason(link, { carriesFiles });
                  const carryNote = carriesMoves
                    ? linkContextCarryNote(link, effectiveContextCarry)
                    : null;
                  return (
                    <View key={link.environmentId} className="gap-1">
                      <Button
                        label={`${stopFirst ? "Stop and continue" : "Continue"} on ${link.label}${reason === null ? "" : ", conversation only"}`}
                        disabled={pending !== null || queued}
                        loading={pending === link.environmentId}
                        onPress={() => void submit(link.environmentId, link.label, reason !== null)}
                        fullWidth
                      />
                      {reason && <Text>{reason}</Text>}
                      {carryNote && (
                        <Text className="text-xs text-foreground-muted">{carryNote}</Text>
                      )}
                      {pending === link.environmentId && link.access === "full-access" && (
                        <Text>
                          Preparing the project on {link.label} if it needs one. A first clone can
                          take a few minutes.
                        </Text>
                      )}
                    </View>
                  );
                })
              ) : (
                <>
                  <Text accessibilityRole="alert">
                    Conversation only: {conversationOnly.reason}
                  </Text>
                  <Button
                    label={`Continue on ${conversationOnly.label} with the conversation only`}
                    disabled={pending !== null}
                    loading={pending === conversationOnly.destination}
                    onPress={() =>
                      void submit(conversationOnly.destination, conversationOnly.label, true)
                    }
                    fullWidth
                  />
                  <Button
                    label="Back"
                    tone="text"
                    disabled={pending !== null}
                    onPress={() => setConversationOnly(null)}
                    fullWidth
                  />
                </>
              )}
              {error && <Text accessibilityRole="alert">{error}</Text>}
            </>
          )}
        </View>
      </FitSheet>
    </Sheet>
  );
}
