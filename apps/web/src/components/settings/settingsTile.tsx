import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { create } from "zustand";

import { useRightPanelStore } from "../../rightPanelStore";
import { Button } from "../ui/button";

interface SettingsTileState {
  ownerKey: string | null;
  host: HTMLDivElement | null;
}

export const useSettingsTile = create<SettingsTileState>(() => ({ ownerKey: null, host: null }));

export function openSettingsTile(owner: ScopedThreadRef) {
  useSettingsTile.setState({ ownerKey: scopedThreadKey(owner), host: null });
  useRightPanelStore.getState().openView(owner, "settings", null, "tile-2");
}

export function SettingsTileSlot({ owner }: { owner: ScopedThreadRef | null }) {
  const navigate = useNavigate();
  const ownerKey = owner ? scopedThreadKey(owner) : null;
  const active = useSettingsTile((state) => ownerKey !== null && state.ownerKey === ownerKey);
  const bind = (host: HTMLDivElement | null) => {
    if (ownerKey !== null && useSettingsTile.getState().ownerKey === ownerKey) {
      useSettingsTile.setState({ host });
    }
  };

  if (active)
    return <div ref={bind} data-settings-tile-host className="flex min-h-0 min-w-0 flex-1" />;
  return (
    <div className="m-auto p-3">
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          if (!owner) return;
          openSettingsTile(owner);
          void navigate({ to: "/settings" });
        }}
      >
        Open Settings
      </Button>
    </div>
  );
}
