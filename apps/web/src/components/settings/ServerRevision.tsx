import type { EnvironmentPresentation } from "@weave/client-runtime/connection";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { InlineButton } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/**
 * The commit a connected server was built from, shortened, after a `·` separator, with the full
 * value one click away. Renders nothing when the server sent none: dev runs and older servers.
 */
export function ServerRevision({
  environment,
}: {
  readonly environment: Pick<EnvironmentPresentation, "connection" | "serverConfig">;
}) {
  // A cached config outlives its connection, so only a live one names the running build.
  const sourceCommit =
    environment.connection.phase === "connected"
      ? environment.serverConfig?.sourceCommit
      : undefined;
  if (sourceCommit === undefined) return null;

  return (
    <>
      <span aria-hidden className="shrink-0">
        ·
      </span>
      <ServerRevisionButton commit={sourceCommit} />
    </>
  );
}

export function ServerRevisionButton({
  commit,
  name = "server",
}: {
  commit: string;
  name?: string;
}) {
  const { copyToClipboard } = useCopyToClipboard<void>({
    target: "server revision",
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not copy server revision",
          description: error.message,
        }),
      );
    },
  });
  return (
    <code className="shrink-0 text-2xs">
      <Tooltip>
        <TooltipTrigger
          render={
            <InlineButton
              tone="muted"
              aria-label={`Copy ${name} revision ${commit}`}
              onClick={() => copyToClipboard(commit, undefined)}
            >
              {commit.slice(0, 12)}
            </InlineButton>
          }
        />
        <TooltipPopup side="top">
          <span className="block">Server built from {commit}</span>
          <span className="block text-muted-foreground">Click to copy</span>
        </TooltipPopup>
      </Tooltip>
    </code>
  );
}
