import { MessagesSquareIcon } from "lucide-react";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { COMPOSER_ICON_COLOR } from "./ComposerControl";

/** Starts a side chat on the thread; it sits beside Fork under the composer. */
export function OpenSideChatButton({ onOpen }: { readonly onOpen: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="Open a side chat"
            onClick={onOpen}
          />
        }
      >
        <MessagesSquareIcon className={COMPOSER_ICON_COLOR} />
      </TooltipTrigger>
      <TooltipPopup side="top">Open a side chat</TooltipPopup>
    </Tooltip>
  );
}
