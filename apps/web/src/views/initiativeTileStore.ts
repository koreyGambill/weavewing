import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";
import { create } from "zustand";

type InitiativeSection = `initiative:${string}`;

/**
 * The initiative each Initiative tile shows, by its thread's tiles and its tile id, kept apart from
 * the side panel's. It lives in memory only, so a tile restored from storage shows its thread's
 * first initiative.
 */
const useInitiativeTileStore = create<{
  readonly byTile: Readonly<Record<string, InitiativeSection>>;
}>(() => ({ byTile: {} }));

const tileKey = (owner: ScopedThreadRef, surfaceId: string) =>
  `${scopedThreadKey(owner)}|${surfaceId}`;

export function useTileInitiative(owner: ScopedThreadRef, surfaceId: string) {
  return useInitiativeTileStore((state) => state.byTile[tileKey(owner, surfaceId)] ?? null);
}

/** Shows `section` in the tile, or its thread's first initiative when null. */
export function setTileInitiative(
  owner: ScopedThreadRef,
  surfaceId: string,
  section: InitiativeSection | null,
) {
  useInitiativeTileStore.setState(({ byTile }) => {
    const { [tileKey(owner, surfaceId)]: _previous, ...rest } = byTile;
    return { byTile: section ? { ...rest, [tileKey(owner, surfaceId)]: section } : rest };
  });
}

/** The tile's initiative, forgotten as the tile hands it back to the side panel. */
export function takeTileInitiative(owner: ScopedThreadRef, surfaceId: string) {
  const section = useInitiativeTileStore.getState().byTile[tileKey(owner, surfaceId)] ?? null;
  setTileInitiative(owner, surfaceId, null);
  return section;
}

/** The initiative a side panel section shows, without its add-thread form, else null. */
export function initiativeOfSection(section: string | null): InitiativeSection | null {
  if (!section?.startsWith("initiative:")) return null;
  const [, environment = "", group = ""] = section.split(":");
  return group ? `initiative:${environment}:${group}:false` : null;
}
