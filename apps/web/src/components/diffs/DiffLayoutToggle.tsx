import { Columns2Icon, Rows3Icon } from "lucide-react";

import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";

import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** One button that flips the persisted diff layout; its icon shows the layout in use. */
export function DiffLayoutToggle() {
  const diffLayout = useClientSettings((settings) => settings.diffLayout);
  const nextLayout = diffLayout === "split" ? "stacked" : "split";
  const label = nextLayout === "split" ? "Switch to split view" : "Switch to stacked view";

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            onClick={() => updateClientSettings({ diffLayout: nextLayout })}
          />
        }
      >
        {diffLayout === "split" ? (
          <Columns2Icon className="size-3.5" />
        ) : (
          <Rows3Icon className="size-3.5" />
        )}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}
