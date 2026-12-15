import {
  ENVIRONMENT_ACCENTS,
  type EnvironmentAccentName,
} from "@weave/client-runtime/environment-accents";

import {
  EnvironmentAccentDot,
  saveEnvironmentAccent,
  useEnvironmentAccent,
} from "../EnvironmentAccent";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const NONE = "none";

function isAccentName(value: unknown): value is EnvironmentAccentName {
  return ENVIRONMENT_ACCENTS.some((accent) => accent.name === value);
}

/** The color this device shows for an environment, picked from one compact menu. */
export function EnvironmentAccentPicker({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: string;
  readonly environmentLabel: string;
}) {
  const accent = useEnvironmentAccent(environmentId);
  const summary = `Color: ${accent?.name ?? "None"}`;
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  // Touch targets grow to 44px; the margin keeps this one clear of its neighbours'.
                  className="pointer-coarse:mx-3"
                  aria-label={`${summary} for ${environmentLabel}`}
                />
              }
            />
          }
        >
          {accent ? (
            <EnvironmentAccentDot accent={accent} className="size-2.5" />
          ) : (
            <span
              aria-hidden
              data-environment-accent="none"
              className="size-2.5 shrink-0 rounded-full border border-dashed border-muted-foreground/60"
            />
          )}
        </TooltipTrigger>
        <TooltipPopup side="top">{summary}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        <MenuGroup>
          <MenuGroupLabel>Color on this device</MenuGroupLabel>
          <MenuRadioGroup
            value={accent?.name ?? NONE}
            onValueChange={(next) => {
              void saveEnvironmentAccent(environmentId, isAccentName(next) ? next : null);
            }}
          >
            <MenuRadioItem value={NONE} closeOnClick>
              None
            </MenuRadioItem>
            {ENVIRONMENT_ACCENTS.map((option) => (
              <MenuRadioItem key={option.name} value={option.name} closeOnClick>
                <span className="flex items-center gap-2">
                  <EnvironmentAccentDot accent={option} />
                  {option.name}
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
