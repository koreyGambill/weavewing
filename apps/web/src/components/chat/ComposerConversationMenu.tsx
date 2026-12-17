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
import { type RefObject, useRef, useState } from "react";

import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { COMPOSER_ICON_COLOR } from "./ComposerControl";
import { composerFloatingLayerProps, useComposerMenuProps } from "./composerEventScope";
import {
  type ComposerLocation,
  type ComposerLocationHandle,
  useContinueOnAnotherMachine,
} from "./composerLocationActions";
import { ComposerLocationMenuContent, ContinueOnAnotherMachineItem } from "./ComposerWhereLine";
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
 * chat, the thread's Location with the location picker's own actions, and Continue on another
 * machine. A null option leaves its item out; with none left the menu does not render.
 * Its trigger is a plain button inside the composer form, so opening it never sends.
 */
export function ComposerConversationMenu({
  handoffSource,
  locationThread,
  location,
  fork,
  sideChat,
}: {
  readonly handoffSource: ScopedThreadRef | null;
  /** The started thread that may continue on another machine; null leaves that out. */
  readonly locationThread: ScopedThreadRef | null;
  /** The chat view's location picker, whose actions the Location submenu offers; null leaves it out. */
  readonly location: RefObject<ComposerLocationHandle | null> | null;
  readonly fork: ComposerForkOption | null;
  readonly sideChat: ComposerSideChatOption | null;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const handoff = useRef<SummaryHandoffHandle>(null);
  const handoffAvailable = useSummaryHandoffAvailable(handoffSource);
  const continueElsewhere = useContinueOnAnotherMachine(locationThread);
  const [forking, setForking] = useState(false);
  // Read from the picker as the menu opens, so it offers what the picker offers right then.
  const [openLocation, setOpenLocation] = useState<ComposerLocation | null>(null);
  // Set when an item opens another popup, so closing this menu does not take focus back.
  const [focusHandedOff, setFocusHandedOff] = useState(false);
  const menuProps = useComposerMenuProps();
  const conversationItems = handoffAvailable || fork !== null || sideChat !== null;
  const locationItems = location !== null || continueElsewhere !== null;
  if (!conversationItems && !locationItems) return null;
  return (
    <>
      <Menu
        onOpenChange={(open) => {
          if (!open) return;
          setFocusHandedOff(false);
          setOpenLocation(location?.current?.location() ?? null);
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
          {conversationItems && (openLocation !== null || continueElsewhere !== null) ? (
            <MenuSeparator />
          ) : null}
          {openLocation ? (
            <MenuSub>
              <MenuSubTrigger>
                <MapPinIcon />
                <MenuItemLabel>Location</MenuItemLabel>
              </MenuSubTrigger>
              <MenuSubPopup
                className="max-w-[min(28rem,calc(100vw-2rem))]"
                {...composerFloatingLayerProps}
              >
                <ComposerLocationMenuContent
                  location={openLocation}
                  anchor={() => triggerRef.current}
                  onHandOff={() => setFocusHandedOff(true)}
                  withContinue={false}
                />
              </MenuSubPopup>
            </MenuSub>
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
