import { OnlyIn } from "../../profiles/OnlyIn";
import { useProfiles } from "../../profiles/profiles";
import { homeOf, onlyProfileOn } from "../../profiles/profiles.logic";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import {
  conversationOnlyReason,
  handoffResultSummary,
  linkContextCarryNote,
  linkConversationOnlyReason,
} from "@weave/client-runtime/thread-transfer";
import {
  CommandId,
  type EnvironmentId,
  type OrchestrationV2ContextCarry,
  type ScopedThreadRef,
  type ThreadHandoffResult,
} from "@weave/contracts";
import { formatContextWindowTokens } from "@weave/shared/usageFormat";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useThreadShell } from "../../state/entities";
import { environmentPresentations, useEnvironmentPresentation } from "../../state/presentation";
import { handoffThreadDialogAtom, peerLinkEnvironment } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { CONNECT_WIZARD_HASH } from "../settings/environments/connectWizardStore";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { ContextCarryMenu } from "./ContextCarryMenu";

export function ThreadHandoffDialogHost() {
  const thread = useAtomValue(handoffThreadDialogAtom);
  return thread && <ThreadHandoffDialog key={JSON.stringify(thread)} thread={thread} />;
}

export function ThreadHandoffLink({
  thread,
  direction,
}: {
  readonly thread: ScopedThreadRef & { readonly environmentLabel: string };
  readonly direction: "from" | "on";
}) {
  const { presentation } = useEnvironmentPresentation(thread.environmentId);
  const label = presentation?.entry.target.label ?? thread.environmentLabel;
  const connected = presentation?.connection.phase === "connected";
  const text = direction === "from" ? `Continued from ${label}` : `Continued on ${label}`;
  return connected ? (
    <Link
      to="/$environmentId/$threadId"
      params={{ environmentId: thread.environmentId, threadId: thread.threadId }}
      className="max-w-40 shrink-0 truncate text-xs text-muted-foreground underline-offset-4 hover:underline"
    >
      {text}
    </Link>
  ) : (
    <Tooltip>
      <TooltipTrigger
        render={
          <span tabIndex={0} className="max-w-40 shrink-0 truncate text-xs text-muted-foreground" />
        }
      >
        {text}
      </TooltipTrigger>
      <TooltipPopup>Pair this client with the other machine to open the thread.</TooltipPopup>
    </Tooltip>
  );
}

function ThreadHandoffDialog({ thread }: { readonly thread: ScopedThreadRef }) {
  const links = useEnvironmentQuery(
    peerLinkEnvironment.list({ environmentId: thread.environmentId, input: {} }),
  );
  const move = useAtomCommand(orchestrationEnvironment.v2.dispatchCommand, {
    reportFailure: false,
  });
  const [pending, setPending] = useState<EnvironmentId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ThreadHandoffResult | null>(null);
  // The destination refused the files; the user decides whether the conversation goes alone.
  const [conversationOnly, setConversationOnly] = useState<{
    readonly destination: EnvironmentId;
    readonly label: string;
    readonly reason: string;
  } | null>(null);
  const shell = useThreadShell(thread);
  // The source server sends the files, so an older one carries only the conversation.
  const capabilities = useAtomValue(environmentPresentations.serverConfigsAtom).get(
    thread.environmentId,
  )?.environment.capabilities;
  const carriesFiles = capabilities?.threadHandoffWorkspace === true;
  const carriesSessions = carriesFiles && capabilities?.threadHandoffNativeSessions !== undefined;
  const carriesMoves = capabilities?.contextCarryMoves === true;
  const summaryAvailable = capabilities?.contextCarrySummary === true;
  // The thread's own profile counts, which a visiting thread does not share with the open one.
  const { profiles } = useProfiles();
  const home = shell === null ? undefined : homeOf(shell, profiles);
  const [carrySession, setCarrySession] = useState(true);
  const [contextCarry, setContextCarry] = useState<OrchestrationV2ContextCarry>({ mode: "whole" });
  const effectiveContextCarry =
    contextCarry.mode === "summary" && !summaryAvailable
      ? ({ mode: "whole" } as const)
      : contextCarry;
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
  const close = () => appAtomRegistry.set(handoffThreadDialogAtom, null);
  const { presentation: destination } = useEnvironmentPresentation(result?.environmentId ?? null);
  const destinationConnected = destination?.connection.phase === "connected";
  const destinationLabel = destination?.entry.target.label ?? result?.environmentLabel;
  const targets =
    links.data?.links.filter(
      (link) => link.access !== "read-only" && link.status === "reachable",
    ) ?? [];

  const submit = async (destination: EnvironmentId, label: string, withoutFiles: boolean) => {
    setPending(destination);
    setError(null);
    setConversationOnly(null);
    const outcome = await move({
      environmentId: thread.environmentId,
      input: {
        type: "thread.transfer",
        commandId: CommandId.make(randomUUID()),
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
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && pending === null) close();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {result ? "Conversation handed off" : "Continue on another machine"}
          </DialogTitle>
          <DialogDescription>
            {result
              ? handoffResultSummary(result, destinationLabel ?? result.environmentLabel)
              : `Choose a linked machine. The branch, uncommitted edits and evidence folders go with the conversation over a full-access link, and a machine without this project adds it first, cloning the repository if needed. Attachments stay here.${queued ? " This thread has a queued message. Send or remove it first." : stopFirst ? " This thread is still working, so it stops first." : ""}`}
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <>
            {destinationConnected ? null : (
              <DialogPanel>
                <p className="text-sm text-muted-foreground">
                  This client isn’t connected to {destinationLabel}. Open Weavewing on that machine
                  to find the thread, or get a pairing link from it and connect here.
                </p>
              </DialogPanel>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={close}>
                Done
              </Button>
              {destinationConnected ? (
                <Button
                  render={
                    <Link
                      to="/$environmentId/$threadId"
                      params={{ environmentId: result.environmentId, threadId: result.threadId }}
                      onClick={close}
                    />
                  }
                >
                  Open destination thread
                </Button>
              ) : (
                <Button
                  render={
                    <Link to="/settings/connections" hash={CONNECT_WIZARD_HASH} onClick={close} />
                  }
                >
                  Connect to machine
                </Button>
              )}
            </DialogFooter>
          </>
        ) : (
          <DialogPanel>
            <div className="grid gap-2">
              {links.error && (
                <p role="alert" className="text-sm text-destructive">
                  {links.error}
                </p>
              )}
              {links.data === null && links.error === null && (
                <p role="status" className="text-sm text-muted-foreground">
                  Checking linked machines…
                </p>
              )}
              {links.data !== null && targets.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  Add a reachable link with write access in Settings → Environments.
                </p>
              )}
              {carriesMoves && conversationOnly === null && targets.length > 0 && (
                <div className="grid gap-1.5 pb-1">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-sm font-medium text-foreground">Context carry</span>
                    <ContextCarryMenu
                      carry={effectiveContextCarry}
                      summaryAvailable={summaryAvailable}
                      disabled={pending !== null}
                      side="bottom"
                      align="end"
                      tooltip="Choose how much conversation context moves to the other machine"
                      wholeDetail="Resumes a Claude or Codex session when files travel; otherwise carries the full saved conversation as text."
                      onCarryChange={setContextCarry}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">{carryDescription}</p>
                </div>
              )}
              {!carriesMoves &&
                carriesSessions &&
                conversationOnly === null &&
                targets.length > 0 && (
                  <label className="flex cursor-pointer items-start gap-3 pb-1">
                    <Checkbox
                      className="mt-0.5"
                      checked={carrySession}
                      disabled={pending !== null}
                      onCheckedChange={(checked) => setCarrySession(checked === true)}
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-foreground">
                        Carry provider session
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        A Claude or Codex session resumes there with its tool calls. Its transcript
                        can hold secrets the agent read, and goes only to your linked machine.
                      </span>
                    </span>
                  </label>
                )}
              {conversationOnly === null ? (
                targets.map((link) => {
                  const reason = linkConversationOnlyReason(link, { carriesFiles });
                  const carryNote = carriesMoves
                    ? linkContextCarryNote(link, effectiveContextCarry)
                    : null;
                  const onlyIn = onlyProfileOn(link.environmentId, thread.environmentId, {
                    profiles,
                    open: home ?? null,
                  });
                  return (
                    <div key={link.environmentId} className="grid gap-1">
                      <Button
                        variant="outline"
                        disabled={pending !== null || queued || onlyIn !== null}
                        onClick={() => void submit(link.environmentId, link.label, reason !== null)}
                      >
                        {pending === link.environmentId
                          ? `${stopFirst ? "Stopping and moving" : "Moving"} to ${link.label}…`
                          : `${stopFirst ? "Stop and continue" : "Continue"} on ${link.label}${reason === null ? "" : ", conversation only"}`}
                      </Button>
                      <OnlyIn profileName={onlyIn} />
                      {reason && <p className="text-xs text-muted-foreground">{reason}</p>}
                      {carryNote && <p className="text-xs text-muted-foreground">{carryNote}</p>}
                      {pending === link.environmentId && link.access === "full-access" && (
                        <p role="status" className="text-xs text-muted-foreground">
                          Preparing the project on {link.label} if it needs one. A first clone can
                          take a few minutes.
                        </p>
                      )}
                    </div>
                  );
                })
              ) : (
                <>
                  <p role="alert" className="text-sm">
                    Conversation only: {conversationOnly.reason}
                  </p>
                  <Button
                    variant="outline"
                    disabled={pending !== null}
                    onClick={() =>
                      void submit(conversationOnly.destination, conversationOnly.label, true)
                    }
                  >
                    {pending === conversationOnly.destination
                      ? `Moving to ${conversationOnly.label}…`
                      : `Continue on ${conversationOnly.label} with the conversation only`}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={pending !== null}
                    onClick={() => setConversationOnly(null)}
                  >
                    Back
                  </Button>
                </>
              )}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
            </div>
          </DialogPanel>
        )}
      </DialogPopup>
    </Dialog>
  );
}
