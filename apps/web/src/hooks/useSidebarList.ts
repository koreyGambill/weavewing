import type { ClientSettings, SidebarList, SidebarViewContent } from "@weave/contracts/settings";

import * as Schema from "effect/Schema";

import {
  DEFAULT_SIDEBAR_LIST,
  SIDEBAR_FIELDS,
  type SidebarFieldId,
  type SidebarFields,
} from "../components/sidebar/sidebarFields";
import {
  ensureClientSettingsHydrated,
  getClientSettings,
  isClientSettingsHydrated,
  updateClientSettings,
  useClientSettings,
} from "./useSettings";
import { useLocalStorage } from "./useLocalStorage";

type SidebarSettingKey =
  | "sidebarList"
  | "sidebarSavedViews"
  | "sidebarThreadOrder"
  | "sidebarArcOrder"
  | "sidebarClosedArcs"
  | "sidebarArcHomes";

/** Saves what `change` makes of the stored value, once it is loaded, so a default never replaces it. */
export function updateSidebarSetting<Key extends SidebarSettingKey>(
  key: Key,
  change: (current: ClientSettings[Key]) => NonNullable<ClientSettings[Key]>,
): void {
  const save = () => updateClientSettings({ [key]: change(getClientSettings()[key]) });
  if (isClientSettingsHydrated()) void save();
  // Settings that cannot be read are reported where they load.
  else void ensureClientSettingsHydrated().then(save, () => undefined);
}

const setList = (change: (current: SidebarList) => SidebarList) =>
  updateSidebarSetting("sidebarList", (current) => change(current ?? DEFAULT_SIDEBAR_LIST));

/** Temporary: two ways to show what belongs to a group and an arc, to compare on the real list. */
export const SidebarLook = Schema.Literals(["flat", "soft"]);
export type SidebarLook = typeof SidebarLook.Type;
export const useSidebarLook = () =>
  useLocalStorage<SidebarLook, SidebarLook>("weave:sidebar:look", "flat", SidebarLook);

const selectFields = ({ sidebarList: list = DEFAULT_SIDEBAR_LIST }: ClientSettings) => {
  const changes = list.changes[list.density];
  return Object.fromEntries(
    SIDEBAR_FIELDS.map((field) => [field.id, changes[field.id] ?? field[list.density]]),
  ) as SidebarFields;
};

/** How the thread list is grouped, how dense it is, how it is ordered and what each row shows. */
export function useSidebarList() {
  const list = useClientSettings((settings) => settings.sidebarList) ?? DEFAULT_SIDEBAR_LIST;
  // Selected, so it keeps its reference and an unrelated render never redraws the rows.
  const fields = useClientSettings(selectFields);
  return {
    list,
    fields,
    choose: (next: Partial<Omit<SidebarList, "changes">>) =>
      setList((current) => ({ ...current, ...next })),
    applyView: (view: SidebarViewContent) =>
      setList((current) => ({
        ...current,
        group: view.group,
        folders: view.folders,
        density: view.density,
        order: view.order,
        changes: { ...current.changes, [view.density]: view.fields },
      })),
    isChanged: (id: SidebarFieldId) =>
      fields[id] !== SIDEBAR_FIELDS.find((field) => field.id === id)![list.density],
    setField: (id: SidebarFieldId, shown: boolean) =>
      setList((current) => {
        const { [id]: _, ...others } = current.changes[current.density];
        const starts = SIDEBAR_FIELDS.find((field) => field.id === id)![current.density];
        return {
          ...current,
          changes: {
            ...current.changes,
            [current.density]: shown === starts ? others : { ...others, [id]: shown },
          },
        };
      }),
    resetFields: () =>
      setList((current) => ({
        ...current,
        changes: { ...current.changes, [current.density]: {} },
      })),
  };
}
