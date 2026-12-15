import type { ScopedThreadRef } from "@weave/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRightIcon, MessagesSquareIcon } from "lucide-react";

import { resolveThreadOpenRoute } from "../../lib/sideChatPane";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/**
 * Names the other thread whose main chat a tile shows and opens that thread's own workspace. The
 * host keeps its tiles, so returning to it finds this chat where it was.
 */
export function RelatedThreadBanner(props: {
  readonly threadRef: ScopedThreadRef;
  readonly hostRef: ScopedThreadRef;
  readonly fallbackTitle: string;
}) {
  const navigate = useNavigate();
  const shell = useQuietThreadShell(props.threadRef);
  const crossEnvironment = props.threadRef.environmentId !== props.hostRef.environmentId;
  const environment = useEnvironment(crossEnvironment ? props.threadRef.environmentId : null);
  const title = shell?.title.trim() || props.fallbackTitle;
  const description = environment ? `${environment.label} · ${title}` : title;
  return (
    <div
      data-related-thread-banner
      className="flex h-8 shrink-0 items-center gap-2 border-b px-3 text-xs"
    >
      <MessagesSquareIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="shrink-0 text-muted-foreground">Main chat of</span>
      <Tooltip>
        <TooltipTrigger
          render={<span tabIndex={0} className="min-w-0 truncate font-medium text-foreground" />}
        >
          {description}
        </TooltipTrigger>
        <TooltipPopup side="bottom">{description}</TooltipPopup>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="compact"
              variant="ghost"
              className="ms-auto shrink-0"
              aria-label={`Switch workspace to ${title}`}
              onClick={() =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(resolveThreadOpenRoute(props.threadRef, shell)),
                })
              }
            />
          }
        >
          <ArrowUpRightIcon aria-hidden="true" />
          <span className="@max-[22rem]/related-thread:sr-only">Switch workspace</span>
        </TooltipTrigger>
        <TooltipPopup side="bottom">Open {title} in its own workspace</TooltipPopup>
      </Tooltip>
    </div>
  );
}
