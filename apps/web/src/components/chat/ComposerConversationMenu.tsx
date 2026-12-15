import { canForkProjectedAssistantItem } from "@weave/client-runtime/state/thread-workflows";
import type { ThreadStructureVisibleTurnItem } from "@weave/client-runtime/state/shell";
import type { EnvironmentId, RunId, ScopedThreadRef, ThreadId } from "@weave/contracts";
import {
  ChevronDownIcon,
  FileOutputIcon,
  GitForkIcon,
  MessagesSquareIcon,
  SendIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuItemDetail, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { COMPOSER_ICON_COLOR } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";
import {
  type SummaryHandoffHandle,
  SummaryHandoffAction,
  useSummaryHandoffAvailable,
} from "./SummaryHandoffAction";

export type ComposerForkOption = {
  readonly environmentId: EnvironmentId;
  readonly source: ThreadStructureVisibleTurnItem;
  readonly disabledReason: string | null;
  readonly onFork: (input: { sourceThreadId: ThreadId; runId: RunId }) => Promise<void>;
};

export type ComposerSideChatOption = {
  readonly disabledReason: string | null;
  readonly onOpen: () => void;
};

const MENU_LABEL = "Hand off, fork, or side chat";

/**
 * One paper-airplane menu for the ways to take a conversation elsewhere: Hand off, Fork and
 * Side chat. A null option leaves its item out; with none left the menu does not render.
 * Its trigger is a plain button inside the composer form, so opening it never sends.
 */
export function ComposerConversationMenu({
  handoffSource,
  fork,
  sideChat,
}: {
  readonly handoffSource: ScopedThreadRef | null;
  readonly fork: ComposerForkOption | null;
  readonly sideChat: ComposerSideChatOption | null;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const handoff = useRef<SummaryHandoffHandle>(null);
  const handoffAvailable = useSummaryHandoffAvailable(handoffSource);
  const [forking, setForking] = useState(false);
  const menuProps = useComposerMenuProps();
  if (!handoffAvailable && fork === null && sideChat === null) return null;
  return (
    <>
      <Menu>
        <Tooltip>
          <TooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button
                    ref={triggerRef}
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={MENU_LABEL}
                  />
                }
              />
            }
          >
            <SendIcon aria-hidden="true" className={COMPOSER_ICON_COLOR} />
            <ChevronDownIcon aria-hidden="true" className="size-3 opacity-60" />
          </TooltipTrigger>
          <TooltipPopup side="top">{MENU_LABEL}</TooltipPopup>
        </Tooltip>
        <MenuPopup align="start" side="top" {...menuProps}>
          {handoffAvailable ? (
            <MenuItem onClick={() => handoff.current?.open()}>
              <FileOutputIcon />
              <MenuItemLabel>Hand off</MenuItemLabel>
            </MenuItem>
          ) : null}
          {fork ? (
            <ForkMenuItem
              option={fork}
              forking={forking}
              onFork={(input) => {
                setForking(true);
                void fork.onFork(input).finally(() => setForking(false));
              }}
            />
          ) : null}
          {sideChat ? (
            <MenuItem disabled={sideChat.disabledReason !== null} onClick={sideChat.onOpen}>
              <MessagesSquareIcon />
              <MenuItemLabel>Open a side chat</MenuItemLabel>
              {sideChat.disabledReason ? (
                <MenuItemDetail truncate title={sideChat.disabledReason}>
                  {sideChat.disabledReason}
                </MenuItemDetail>
              ) : null}
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
      {handoffAvailable && handoffSource ? (
        <SummaryHandoffAction source={handoffSource} handle={handoff} finalFocus={triggerRef} />
      ) : null}
    </>
  );
}

function ForkMenuItem({
  option,
  forking,
  onFork,
}: {
  readonly option: ComposerForkOption;
  readonly forking: boolean;
  readonly onFork: (input: { sourceThreadId: ThreadId; runId: RunId }) => void;
}) {
  const { source } = option;
  const support = useV2ItemSupport({
    environmentId: option.environmentId,
    sourceThreadId: source.sourceThreadId,
    sourceItemId: source.sourceItemId,
  });
  const supported = canForkProjectedAssistantItem({
    projectedItem: source,
    runStatus: support.run?.status,
    capabilities: support.providerSession?.capabilities,
  });
  const detail = forking
    ? "Forking…"
    : (option.disabledReason ?? (supported ? null : "The last turn can’t be forked."));
  return (
    <MenuItem
      disabled={forking || option.disabledReason !== null || !supported}
      onClick={() => {
        if (source.item.runId === null) return;
        onFork({ sourceThreadId: source.sourceThreadId, runId: source.item.runId });
      }}
    >
      <GitForkIcon />
      <MenuItemLabel>Fork conversation</MenuItemLabel>
      {detail ? (
        <MenuItemDetail truncate title={detail}>
          {detail}
        </MenuItemDetail>
      ) : null}
    </MenuItem>
  );
}
