import { Alert, AlertDescription } from "../ui/alert";
import type { AuthSessionState } from "@weave/contracts";
import { ConnectionTransientError } from "@weave/client-runtime/connection";
import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import { getPairingTokenFromUrl, resolveRemotePairingTarget } from "@weave/shared/remote";
import { parseUrl } from "@weave/shared/url";
import * as Schema from "effect/Schema";
import React, { startTransition, useEffect, useRef, useState } from "react";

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
}: {
  readonly computer?: string | null;
  readonly address: string;
}) {
  const rows = [
    ["This window", describeThisWindow()],
    ...(computer ? [["Computer", computer]] : []),
    ["Address", address],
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

export function PairingRouteSurface({
  auth,
  initialErrorMessage,
  onAuthenticated,
}: {
  auth: AuthSessionState["auth"] | null;
  initialErrorMessage?: string;
  onAuthenticated: () => void;
}) {
  const [linkCode, setLinkCode] = useState(peekPairingTokenFromUrl);
  const [computer, setComputer] = useState<string | null>(null);
  const [credential, setCredential] = useState("");
  const [errorMessage, setErrorMessage] = useState(initialErrorMessage ?? "");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submitCredential = async (nextCredential: string) => {
    setIsSubmitting(true);
    setErrorMessage("");

    const submitError = await submitServerAuthCredential(nextCredential).then(
      () => null,
      (error: unknown) => ({ error }),
    );

    setIsSubmitting(false);

    if (submitError) {
      setErrorMessage(
        isTransientBootstrapError(submitError.error)
          ? `Could not reach ${window.location.origin}. Check that the server is running, then try again.`
          : errorMessageFromUnknown(submitError.error),
      );
      // A refused code cannot work later, so ask for another one.
      if (isPairingCredentialRejected(submitError.error)) {
        setLinkCode(null);
      }
      return;
    }

    startTransition(() => {
      onAuthenticated();
    });
  };

  const handleSubmit = async (event?: React.SubmitEvent<HTMLFormElement>) => {
    event?.preventDefault();
    await submitCredential(pairingCodeFromInput(credential));
  };

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- takes the one-time code out of the address bar and browser history, also when a link is pasted there while this page is open, which only changes the hash
  useEffect(() => {
    const takeLinkCode = () => {
      const code = peekPairingTokenFromUrl();
      if (code === null) return;
      stripPairingTokenFromUrl();
      setLinkCode(code);
      setErrorMessage("");
    };
    stripPairingTokenFromUrl();
    window.addEventListener("hashchange", takeLinkCode);
    return () => window.removeEventListener("hashchange", takeLinkCode);
  }, []);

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

  if (linkCode !== null) {
    return (
      <StandalonePage>
        <StandalonePageHeader
          title={`Connect this window to ${computer ?? window.location.host}?`}
          description={LINK_CODE_EXPLANATION}
        />
        <ConnectionSummary computer={computer} address={window.location.origin} />
        {errorMessage ? (
          <Alert variant="error" className="mt-5">
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}
        <div className="mt-6 flex flex-wrap gap-2">
          <Button disabled={isSubmitting} size="sm" onClick={() => void submitCredential(linkCode)}>
            {isSubmitting ? "Connecting..." : "Connect"}
          </Button>
          <Button
            disabled={isSubmitting}
            size="sm"
            variant="outline"
            onClick={() => window.location.assign("/")}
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
  const [request] = useState(readHostedPairingTarget);
  const [status, setStatus] = useState<"confirm" | "pairing" | "paired" | "error">(
    request ? "confirm" : "error",
  );
  const [message, setMessage] = useState(request ? LINK_CODE_EXPLANATION : INCOMPLETE_LINK);
  const [canRetry, setCanRetry] = useState(false);
  const tokenSubmittedRef = useRef(false);

  const submitHostedPairingRequest = async () => {
    if (!request) {
      setStatus("error");
      setMessage(INCOMPLETE_LINK);
      setCanRetry(false);
      return;
    }

    if (tokenSubmittedRef.current) {
      setStatus("error");
      setMessage("This one-time pairing token was already submitted. Request a new pairing link.");
      setCanRetry(false);
      return;
    }

    setStatus("pairing");
    setMessage("Connecting to this backend.");
    setCanRetry(false);
    tokenSubmittedRef.current = true;

    const result = await connectPairingEnvironment({
      host: request.host,
      pairingCode: request.token,
    });
    if (result._tag === "Success") {
      setStatus("paired");
      setMessage(`${request.label || "The environment"} is saved in this browser.`);
      return;
    }

    const error = squashAtomCommandFailure(result);
    tokenSubmittedRef.current = false;
    setStatus("error");
    // A blocked attempt fails the same way again; it needs another code or address.
    setCanRetry(isConnectionTransientError(error));
    setMessage(errorMessageFromUnknown(error));
  };

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- takes the one-time code out of the address bar and browser history
  useEffect(() => stripPairingTokenFromUrl(), []);

  return (
    <StandalonePage>
      <StandalonePageHeader
        title={
          status === "confirm"
            ? `Connect this window to ${request?.host}?`
            : status === "paired"
              ? "Backend paired"
              : status === "error"
                ? "Pairing failed"
                : "Pairing backend"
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
            <Button size="sm" onClick={() => void submitHostedPairingRequest()}>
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

/** The code in a pasted pairing link, or the text itself when it is not one. */
function pairingCodeFromInput(input: string): string {
  const url = parseUrl(input.trim());
  return (url && getPairingTokenFromUrl(url)) ?? input;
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

  return "Each link works once, for a few minutes. Opening it in this browser also brings you here.";
}
