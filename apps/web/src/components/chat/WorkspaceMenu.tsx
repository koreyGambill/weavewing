import type { LinkTileDestination, SavedTileLayout } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { LayoutTemplate } from "lucide-react";
import { useContext, type ReactNode } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { BackgroundThreadContext } from "./backgroundThread";
import { TILE_LAYOUTS_SETTINGS_TARGET } from "./TileLayoutDialog";
import type { useSavedTileLayouts } from "./useSavedTileLayouts";

const NONE = "none";
const INHERIT = "inherit";
const SYSTEM = "system";

export const LINK_TILE_DESTINATION_LABELS: Readonly<Record<LinkTileDestination, string>> = {
  "tile-2": "Tile 2",
  "tile-1": "Tile 1",
  focused: "Focused tile",
};

function Radio(props: { value: string; children: ReactNode }) {
  return (
    <MenuRadioItem value={props.value}>
      <span className="flex items-center justify-between gap-4">
        <span className="max-w-64 truncate">{props.children}</span>
        <MenuRadioItemIndicator />
      </span>
    </MenuRadioItem>
  );
}

function LayoutRadios(props: { layouts: readonly SavedTileLayout[] }) {
  return props.layouts.map((layout) => (
    <Radio key={layout.id} value={layout.id}>
      {layout.name}
    </Radio>
  ));
}

/** Layout and link-placement controls for the routed thread's tiles. */
export function WorkspaceMenu(props: {
  api: ReturnType<typeof useSavedTileLayouts>;
  comfyTileSpacing: boolean;
  onComfyTileSpacingChange: (enabled: boolean) => void;
  onSaveAs: () => void;
  onReplace: (id: string) => void;
  onApply: (layout: SavedTileLayout) => void;
}) {
  const navigate = useNavigate();
  const background = useContext(BackgroundThreadContext);
  const linkTarget = useClientSettings((settings) =>
    settings.browserLinkTarget === SYSTEM ? SYSTEM : settings.linkTileDestination,
  );
  const { api } = props;
  const globalName = api.layouts.find((layout) => layout.id === api.globalDefaultId)?.name;
  if (background) return null;
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={<Button variant="ghost" size="icon-sm" aria-label="Workspace settings" />}
            />
          }
        >
          <LayoutTemplate />
        </TooltipTrigger>
        <TooltipPopup side="top">Workspace settings: layouts and where links open</TooltipPopup>
      </Tooltip>
      <MenuPopup side="top" align="start" className="w-60">
        <MenuGroup>
          <MenuGroupLabel>Layouts</MenuGroupLabel>
          <MenuCheckboxItem
            variant="switch"
            checked={props.comfyTileSpacing}
            onCheckedChange={props.onComfyTileSpacingChange}
          >
            Comfy tile spacing
          </MenuCheckboxItem>
          <MenuItem onClick={props.onSaveAs}>Save layout as…</MenuItem>
          <MenuSub>
            <MenuSubTrigger disabled={!api.layouts.length}>Apply layout</MenuSubTrigger>
            <MenuSubPopup>
              {api.layouts.map((layout) => (
                <MenuItem key={layout.id} onClick={() => props.onApply(layout)}>
                  <span className="block max-w-64 truncate">{layout.name}</span>
                </MenuItem>
              ))}
            </MenuSubPopup>
          </MenuSub>
          <MenuSub>
            <MenuSubTrigger disabled={!api.layouts.length}>Replace layout</MenuSubTrigger>
            <MenuSubPopup>
              {api.layouts.map((layout) => (
                <MenuItem key={layout.id} onClick={() => props.onReplace(layout.id)}>
                  <span className="block max-w-64 truncate">{layout.name}</span>
                </MenuItem>
              ))}
            </MenuSubPopup>
          </MenuSub>
          {api.projectId !== null && (
            <MenuSub>
              <MenuSubTrigger>Default for this project</MenuSubTrigger>
              <MenuSubPopup>
                <MenuRadioGroup
                  value={
                    api.projectDefaultId === undefined ? INHERIT : (api.projectDefaultId ?? NONE)
                  }
                  onValueChange={(value: string) =>
                    api.setProjectDefault(
                      value === INHERIT ? undefined : value === NONE ? null : value,
                    )
                  }
                >
                  <Radio value={INHERIT}>Use global default ({globalName ?? "None"})</Radio>
                  <Radio value={NONE}>None</Radio>
                  <LayoutRadios layouts={api.layouts} />
                </MenuRadioGroup>
              </MenuSubPopup>
            </MenuSub>
          )}
          <MenuSub>
            <MenuSubTrigger>Default for all projects</MenuSubTrigger>
            <MenuSubPopup>
              <MenuRadioGroup
                value={globalName === undefined ? NONE : api.globalDefaultId!}
                onValueChange={(value: string) =>
                  api.setGlobalDefault(value === NONE ? null : value)
                }
              >
                <Radio value={NONE}>None</Radio>
                <LayoutRadios layouts={api.layouts} />
              </MenuRadioGroup>
            </MenuSubPopup>
          </MenuSub>
          <MenuItem onClick={() => void navigate(TILE_LAYOUTS_SETTINGS_TARGET)}>
            Manage layouts…
          </MenuItem>
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>Open links and previews in</MenuGroupLabel>
          <MenuRadioGroup
            value={linkTarget}
            onValueChange={(value: string) => {
              if (value === SYSTEM) {
                void updateClientSettings({ browserLinkTarget: SYSTEM });
              } else if (value === "focused" || value === "tile-1" || value === "tile-2") {
                void updateClientSettings({ linkTileDestination: value, browserLinkTarget: "app" });
              }
            }}
          >
            {(Object.keys(LINK_TILE_DESTINATION_LABELS) as LinkTileDestination[]).map((value) => (
              <Radio key={value} value={value}>
                {LINK_TILE_DESTINATION_LABELS[value]}
              </Radio>
            ))}
            <Radio value={SYSTEM}>System browser (web links)</Radio>
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
