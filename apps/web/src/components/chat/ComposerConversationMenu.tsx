import { canForkProjectedAssistantItem } from "@weave/client-runtime/state/thread-workflows";
import type { ThreadStructureVisibleTurnItem } from "@weave/client-runtime/state/shell";
import type { EnvironmentId, RunId, ScopedThreadRef, ThreadId } from "@weave/contracts";
import {
  ChevronDownIcon,
  FileOutputIcon,
  GitForkIcon,
  MapPinIcon,
  MessagesSquareIcon,
  SendIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { COMPOSER_ICON_COLOR } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";
import {
  openComposerLocationMenu,
  useComposerLocationPickerShown,
  useContinueOnAnotherMachine,
} from "./composerLocationActions";
import { ContinueOnAnotherMachineItem } from "./ComposerWhereLine";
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

const MENU_LABEL = "Hand off, fork, side chat, or location";

/**
 * One paper-airplane menu for the ways to take a conversation elsewhere: Hand off, Fork, Side
 * chat, and the thread's location, which opens the location picker or continues on another
 * machine. A null option leaves its item out; with none left the menu does not render.
 * Its trigger is a plain button inside the composer form, so opening it never sends.
 */
export function ComposerConversationMenu({
  handoffSource,
  locationThread,
  fork,
  sideChat,
}: {
  readonly handoffSource: ScopedThreadRef | null;
  /** The started thread whose location the menu offers; null leaves the location out. */
  readonly locationThread: ScopedThreadRef | null;
  readonly fork: ComposerForkOption | null;
  readonly sideChat: ComposerSideChatOption | null;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const handoff = useRef<SummaryHandoffHandle>(null);
  const handoffAvailable = useSummaryHandoffAvailable(handoffSource);
  const locationShown = useComposerLocationPickerShown(locationThread);
  const continueElsewhere = useContinueOnAnotherMachine(locationThread);
  const [forking, setForking] = useState(false);
  // Set when an item opens another popup, so closing this menu does not take focus back.
  const [focusHandedOff, setFocusHandedOff] = useState(false);
  const menuProps = useComposerMenuProps();
  const conversationItems = handoffAvailable || fork !== null || sideChat !== null;
  const locationItems = locationShown || continueElsewhere !== null;
  if (!conversationItems && !locationItems) return null;
  return (
    <>
      <Menu
        onOpenChange={(open) => {
          if (open) setFocusHandedOff(false);
        }}
      >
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
        <MenuPopup
          align="start"
          side="top"
          {...menuProps}
          finalFocus={focusHandedOff ? false : menuProps.finalFocus}
        >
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
          {conversationItems && locationItems ? <MenuSeparator /> : null}
          {locationShown && locationThread ? (
            <MenuItem
              onClick={() => {
                setFocusHandedOff(true);
                openComposerLocationMenu(locationThread);
              }}
            >
              <MapPinIcon />
              <MenuItemLabel>Location…</MenuItemLabel>
            </MenuItem>
          ) : null}
          {continueElsewhere ? (
            <ContinueOnAnotherMachineItem
              disabledReason={continueElsewhere.disabledReason}
              onOpen={() => {
                setFocusHandedOff(true);
                continueElsewhere.open();
              }}
            />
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
