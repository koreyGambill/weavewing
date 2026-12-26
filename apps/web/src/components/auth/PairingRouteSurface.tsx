import { Alert, AlertDescription } from "../ui/alert";
import type { AuthSessionState } from "@weave/contracts";
import { ConnectionTransientError } from "@weave/client-runtime/connection";
import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import { readPairingAppLink, resolveRemotePairingTarget } from "@weave/shared/remote";
import * as Schema from "effect/Schema";
import React, { startTransition, useEffect, useEffectEvent, useRef, useState } from "react";

import { describeThisWindow } from "../../connection/clientMetadata";
import { connectPairing } from "../../connection/onboarding";
import {
  fetchPrimaryEnvironmentLabel,
  isPairingCredentialRejected,
  peekPairingTokenFromUrl,
  stripPairingTokenFromUrl,
  submitServerAuthCredential,
} from "../../environments/primary";
import { isTransientBootstrapError } from "../../environments/primary/auth";
import { readHostedPairingRequest } from "../../hostedPairing";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import { useAtomCommand } from "../../state/use-atom-command";

const isConnectionTransientError = Schema.is(ConnectionTransientError);

export function PairingPendingSurface() {
  return (
    <StandalonePage>
      <StandalonePageHeader
        title="Opening the pairing page"
        description="Checking whether this window is already connected."
      />
    </StandalonePage>
  );
}

/** What a pairing link would connect, shown before its one-time code is used. */
function ConnectionSummary({
  computer,
  address,
  linkAddress,
}: {
  readonly computer?: string | null;
  readonly address: string;
  readonly linkAddress?: string | null;
}) {
  const rows = [
    ["This window", describeThisWindow()],
    ...(computer ? [["Computer", computer]] : []),
    [linkAddress ? "This page" : "Address", address],
    ...(linkAddress ? [["The link", linkAddress]] : []),
  ];
  return (
    <dl className="mt-5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-lg border border-border/70 bg-background/55 px-3 py-3 text-sm">
      {rows.map(([name, value]) => (
        <React.Fragment key={name}>
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="break-words">{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

const INCOMPLETE_LINK = "This pairing link has no code, or its address is missing or invalid.";
const LINK_CODE_EXPLANATION =
  "The link's code works once, and it is used only when you press Connect. If this is the wrong window, close it and open the link in the right one.";

/** A code waiting for the person's answer. */
interface OfferedCode {
  readonly code: string;
  /** Where a pasted link points, when that is not this page's address. */
  readonly linkAddress: string | null;
}

function readOfferedCodeFromUrl(): OfferedCode | null {
  const code = peekPairingTokenFromUrl();
  return code === null ? null : { code, linkAddress: null };
}

export function PairingRouteSurface({
  auth,
  initialErrorMessage,
  onAuthenticated,
}: {
  auth: AuthSessionState["auth"] | null;
  initialErrorMessage?: string;
  onAuthenticated: () => void;
}) {
  const [offered, setOffered] = useState(readOfferedCodeFromUrl);
  const offeredRef = useRef(offered);
  const [computer, setComputer] = useState<string | null>(null);
  const [credential, setCredential] = useState("");
  const [errorMessage, setErrorMessage] = useState(initialErrorMessage ?? "");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const offer = (next: OfferedCode | null) => {
    offeredRef.current = next;
    setOffered(next);
  };

  const submitCredential = async (nextCredential: string) => {
    const submittedOffer = offeredRef.current;
    setIsSubmitting(true);
    setErrorMessage("");

    const submitError = await submitServerAuthCredential(nextCredential).then(
      () => null,
      (error: unknown) => ({ error }),
    );

    setIsSubmitting(false);

    if (submitError) {
      // Another link arrived meanwhile; this answer is not about its code.
      if (offeredRef.current !== submittedOffer) return;
      setErrorMessage(
        isTransientBootstrapError(submitError.error)
          ? `Could not reach ${window.location.origin}. Check that the server is running, then try again.`
          : errorMessageFromUnknown(submitError.error),
      );
      // A refused code cannot work later, so ask for another one.
      if (isPairingCredentialRejected(submitError.error)) {
        offer(null);
      }
      return;
    }

    startTransition(() => {
      onAuthenticated();
    });
  };

  const handleSubmit = async (event?: React.SubmitEvent<HTMLFormElement>) => {
    event?.preventDefault();
    const pasted = readPairingInput(credential);
    if (pasted === null) {
      setErrorMessage(INCOMPLETE_LINK);
      return;
    }
    if (pasted.linkAddress !== null) {
      setErrorMessage("");
      offer(pasted);
      return;
    }
    await submitCredential(pasted.code);
  };

  useLinksFromAddressBar(() => {
    offer(readOfferedCodeFromUrl());
    setErrorMessage("");
  });

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reads the computer's name from its server
  useEffect(() => {
    let current = true;
    void fetchPrimaryEnvironmentLabel().then((label) => {
      if (current) setComputer(label);
    });
    return () => {
      current = false;
    };
  }, []);

  if (offered !== null) {
    return (
      <StandalonePage>
        <StandalonePageHeader
          title={
            offered.linkAddress === null
              ? `Connect this window to ${computer ?? window.location.host}?`
              : "Is this link for this computer?"
          }
          description={
            offered.linkAddress === null
              ? LINK_CODE_EXPLANATION
              : "The link names another address than this page. One computer can have several addresses. If they are different computers, cancel and open the link itself. Connect sends its code to this page."
          }
        />
        <ConnectionSummary
          computer={computer}
          address={window.location.origin}
          linkAddress={offered.linkAddress}
        />
        {errorMessage ? (
          <Alert variant="error" className="mt-5">
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}
        <div className="mt-6 flex flex-wrap gap-2">
          <Button
            disabled={isSubmitting}
            size="sm"
            onClick={() => void submitCredential(offered.code)}
          >
            {isSubmitting ? "Connecting..." : "Connect"}
          </Button>
          <Button
            disabled={isSubmitting}
            size="sm"
            variant="outline"
            onClick={() =>
              offered.linkAddress === null ? window.location.assign("/") : offer(null)
            }
          >
            Cancel
          </Button>
        </div>
      </StandalonePage>
    );
  }

  return (
    <StandalonePage>
      <StandalonePageHeader
        title="Pair with this environment"
        description={describeAuthGate(auth?.bootstrapMethods ?? [])}
      />

      <form className="mt-6 space-y-4" onSubmit={(event) => void handleSubmit(event)}>
        <div className="space-y-2">
          <label className="text-sm font-medium" htmlFor="pairing-token">
            Pairing link or code
          </label>
          <Input
            id="pairing-token"
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            disabled={isSubmitting}
            nativeInput
            onChange={(event) => setCredential(event.currentTarget.value)}
            placeholder="Paste the link or its code"
            spellCheck={false}
            value={credential}
          />
        </div>

        {errorMessage ? (
          <Alert variant="error">
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button disabled={isSubmitting} size="sm" type="submit">
            {isSubmitting ? "Pairing..." : "Continue"}
          </Button>
          <Button
            disabled={isSubmitting}
            onClick={() => window.location.reload()}
            size="sm"
            variant="outline"
          >
            Reload app
          </Button>
        </div>
      </form>

      <div className="mt-6 rounded-lg border border-border/70 bg-background/55 px-3 py-3 text-xs leading-relaxed text-muted-foreground">
        {describeSupportedMethods(auth?.bootstrapMethods ?? [])}
      </div>
    </StandalonePage>
  );
}

/**
 * The hosted link's request with the origin it really reaches. A link's raw text can read as another
 * host, through look-alike letters or characters that URL parsing treats specially.
 */
function readHostedPairingTarget() {
  const request = readHostedPairingRequest();
  if (request === null) return null;
  try {
    const { httpBaseUrl } = resolveRemotePairingTarget({
      host: request.host,
      pairingCode: request.token,
    });
    return { ...request, host: new URL(httpBaseUrl).origin };
  } catch {
    return null;
  }
}

export function HostedPairingRouteSurface() {
  const connectPairingEnvironment = useAtomCommand(connectPairing, {
    reportFailure: false,
  });
  const [request, setRequest] = useState(readHostedPairingTarget);
  const requestRef = useRef(request);
  const [status, setStatus] = useState<"confirm" | "pairing" | "paired" | "error">(
    request ? "confirm" : "error",
  );
  const [message, setMessage] = useState(request ? LINK_CODE_EXPLANATION : INCOMPLETE_LINK);
  const [canRetry, setCanRetry] = useState(false);
  const sendingRef = useRef(false);
  const [isSending, setIsSending] = useState(false);

  const submitHostedPairingRequest = async () => {
    if (!request) {
      setStatus("error");
      setMessage(INCOMPLETE_LINK);
      setCanRetry(false);
      return;
    }

    if (sendingRef.current) return;

    setStatus("pairing");
    setMessage("Connecting to this computer.");
    setCanRetry(false);
    sendingRef.current = true;
    setIsSending(true);

    const result = await connectPairingEnvironment({
      host: request.host,
      pairingCode: request.token,
    });
    sendingRef.current = false;
    setIsSending(false);
    if (result._tag === "Success") {
      setStatus("paired");
      setMessage(`${request.label || "The environment"} is saved in this browser.`);
      return;
    }

    // Another link arrived meanwhile; this answer is not about its code.
    if (requestRef.current !== request) return;
    const error = squashAtomCommandFailure(result);
    setStatus("error");
    // A blocked attempt fails the same way again; it needs another code or address.
    setCanRetry(isConnectionTransientError(error));
    setMessage(errorMessageFromUnknown(error));
  };

  useLinksFromAddressBar(() => {
    const next = readHostedPairingTarget();
    requestRef.current = next;
    setRequest(next);
    setStatus(next ? "confirm" : "error");
    setMessage(next ? LINK_CODE_EXPLANATION : INCOMPLETE_LINK);
    setCanRetry(false);
  });

  return (
    <StandalonePage>
      <StandalonePageHeader
        title={
          status === "confirm"
            ? `Connect this window to ${request?.host}?`
            : status === "paired"
              ? "Computer paired"
              : status === "error"
                ? "Pairing failed"
                : "Pairing"
        }
        description={status === "error" ? "Nothing was connected." : message}
      />

      {request ? <ConnectionSummary address={request.host} /> : null}

      {status === "error" ? (
        <Alert variant="error" className="mt-5">
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      ) : null}

      <div className="mt-6 flex flex-wrap gap-2">
        {status === "confirm" ? (
          <>
            <Button
              size="sm"
              disabled={isSending}
              onClick={() => void submitHostedPairingRequest()}
            >
              Connect
            </Button>
            <Button size="sm" variant="outline" onClick={() => window.location.assign("/")}>
              Cancel
            </Button>
          </>
        ) : status === "pairing" ? (
          <Button disabled size="sm">
            Pairing...
          </Button>
        ) : canRetry ? (
          <Button size="sm" onClick={() => void submitHostedPairingRequest()}>
            Try again
          </Button>
        ) : null}
        {status === "paired" ? (
          <Button size="sm" variant="outline" onClick={() => (window.location.href = "/")}>
            Open app
          </Button>
        ) : null}
      </div>
    </StandalonePage>
  );
}

/**
 * Takes a link's one-time code out of the address bar and browser history. A link pasted there
 * while the page is open changes only the hash, so `onLink` runs then, before the code is removed.
 */
function useLinksFromAddressBar(onLink: () => void) {
  const takeLink = useEffectEvent(() => {
    if (peekPairingTokenFromUrl() === null) return;
    onLink();
    stripPairingTokenFromUrl();
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- listens to the address bar and takes the code out of it
  useEffect(() => {
    stripPairingTokenFromUrl();
    const listener = () => takeLink();
    window.addEventListener("hashchange", listener);
    return () => window.removeEventListener("hashchange", listener);
  }, []);
}

/** What was pasted: a bare code, or a link's code with its address. Null for a link without either. */
function readPairingInput(input: string): OfferedCode | null {
  const text = readPairingAppLink(input.trim()) ?? input.trim();
  // Text that looks like a link is never sent whole, because it can hold another server's code.
  if (!text.includes("://") && !/[#?&]token=/.test(text)) return { code: text, linkAddress: null };
  try {
    const target = resolveRemotePairingTarget({ pairingUrl: text });
    const linkAddress = new URL(target.httpBaseUrl).origin;
    return {
      code: target.credential,
      linkAddress: linkAddress === window.location.origin ? null : linkAddress,
    };
  } catch {
    return null;
  }
}

function errorMessageFromUnknown(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return "Authentication failed.";
}

function describeAuthGate(bootstrapMethods: ReadonlyArray<string>): string {
  if (bootstrapMethods.includes("desktop-bootstrap")) {
    return "This environment expects a trusted pairing credential before the app can connect.";
  }

  return "To get a pairing link, run `weavewing pair` on the computer you are connecting to, or create one in its Settings under Environments.";
}

function describeSupportedMethods(bootstrapMethods: ReadonlyArray<string>): string {
  if (
    bootstrapMethods.includes("desktop-bootstrap") &&
    bootstrapMethods.includes("one-time-token")
  ) {
    return "Desktop-managed pairing and one-time pairing tokens are both accepted for this environment.";
  }

  if (bootstrapMethods.includes("desktop-bootstrap")) {
    return "This environment is desktop-managed. Open it from the desktop app or paste a bootstrap credential if one was issued explicitly.";
  }

  return "Each link works once, for a few minutes.";
}
