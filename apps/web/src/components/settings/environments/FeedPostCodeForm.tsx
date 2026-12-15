import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import type { AuthPairingCredentialResult, EnvironmentId } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { useId, useState } from "react";

import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { authEnvironment } from "~/state/auth";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { linkFeeds } from "../LinkAccessPicker";

/**
 * Issues a code that lets someone else's agent post to chosen channels here and do nothing else.
 * The name given here is what its posts carry, whatever the agent calls itself.
 */
export function FeedPostCodeForm({
  environmentId,
  serverLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly serverLabel: string;
}) {
  const nameId = useId();
  const feedsId = useId();
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [feeds, setFeeds] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<AuthPairingCredentialResult | null>(null);
  const [copied, setCopied] = useState(false);
  const feedChannels = linkFeeds(feeds);
  const label = name.trim();
  const ready = !busy && label.length > 0 && feedChannels !== null;

  const create = async () => {
    if (!ready || feedChannels === null) return;
    setBusy(true);
    setError(null);
    const result = await createPairingCredential({
      environmentId,
      input: { label, access: "post-to-feeds", feedChannels },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setCreated(result.value);
      setCopied(false);
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  if (!open) {
    return (
      <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
        Let someone's agent post to feeds…
      </Button>
    );
  }
  if (created !== null) {
    return (
      <div className="space-y-1.5 text-xs">
        <p className="font-medium">Code for {created.label}</p>
        <div className="flex items-center gap-1.5">
          <code className="rounded-sm bg-background px-1.5 py-0.5 font-mono text-sm select-all">
            {created.credential}
          </code>
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              void writeTextToClipboard(created.credential).then(() => setCopied(true))
            }
          >
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
        <p className="text-muted-foreground">
          Send it privately. Their agent adds {serverLabel}'s MCP URL, signs in and enters this
          code. It may then post only to {(created.feedChannels ?? []).join(", ")}, as{" "}
          {created.label}. The code works once, until{" "}
          {new Date(DateTime.toEpochMillis(created.expiresAt)).toLocaleTimeString([], {
            hour: "numeric",
            minute: "2-digit",
          })}
          . Remove its sign-in from this list to cut it off.
        </p>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            setCreated(null);
            setOpen(false);
            setName("");
            setFeeds("");
          }}
        >
          Done
        </Button>
      </div>
    );
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <label htmlFor={nameId} className="space-y-1">
          <span className="block text-xs font-medium">Whose agent</span>
          <Input
            id={nameId}
            size="sm"
            value={name}
            maxLength={256}
            placeholder="Sam's agents"
            autoComplete="off"
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </label>
        <label htmlFor={feedsId} className="space-y-1">
          <span className="block text-xs font-medium">Channels it may post to</span>
          <Input
            id={feedsId}
            size="sm"
            value={feeds}
            placeholder="shared-work"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setFeeds(event.currentTarget.value)}
          />
        </label>
      </div>
      <p className="text-xs text-muted-foreground">
        {feeds.trim().length > 0 && feedChannels === null
          ? "Up to 20 channels, and never alerts."
          : "It can post to these channels and do nothing else here. Its posts carry this name, and agents here treat them as untrusted."}
      </p>
      {error !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-1.5">
        <Button size="xs" type="submit" disabled={!ready}>
          {busy ? "Creating…" : "Create code"}
        </Button>
        <Button size="xs" variant="ghost" type="button" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
