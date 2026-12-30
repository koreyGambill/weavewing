import * as ThreadUndo from "@weave/client-runtime/state/thread-undo";
import type { ClientSettings, SidebarList, SidebarViewContent } from "@weave/contracts/settings";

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

type SidebarSettingKey =
  | "sidebarList"
  | "sidebarSavedViews"
  | "sidebarSavedFilters"
  | "sidebarThreadOrder"
  | "sidebarArcOrder"
  | "sidebarClosedArcs"
  | "sidebarArcHomes"
  | "threadLabelColors";

const SORT_CLAIM = ["sort", "sidebar"] as const;
export const claimSidebarSort = () => ThreadUndo.begin(...SORT_CLAIM);
export const forgetSidebarSort = () => ThreadUndo.invalidate(...SORT_CLAIM);

/** Saves both hand orders at once, so the list never shows one without the other. */
export const saveSidebarOrders = (
  orders: Required<Pick<ClientSettings, "sidebarThreadOrder" | "sidebarArcOrder">>,
) => void updateClientSettings(orders);

/** Saves what `change` makes of the stored value, once it is loaded, so a default never replaces it. */
export function updateSidebarSetting<Key extends SidebarSettingKey>(
  key: Key,
  change: (current: ClientSettings[Key]) => NonNullable<ClientSettings[Key]>,
): void {
  // Undoing a sort now would also take back what the user moved since.
  if (key === "sidebarThreadOrder" || key === "sidebarArcOrder") forgetSidebarSort();
  const save = () => updateClientSettings({ [key]: change(getClientSettings()[key]) });
  if (isClientSettingsHydrated()) void save();
  // Settings that cannot be read are reported where they load.
  else void ensureClientSettingsHydrated().then(save, () => undefined);
}

const setList = (change: (current: SidebarList) => SidebarList) =>
  updateSidebarSetting("sidebarList", (current) => change(current ?? DEFAULT_SIDEBAR_LIST));

const selectFields = ({ sidebarList: list = DEFAULT_SIDEBAR_LIST }: ClientSettings) => {
  const changes = list.changes[list.density];
  return Object.fromEntries(
    SIDEBAR_FIELDS.map((field) => [field.id, changes[field.id] ?? field[list.density]]),
  ) as SidebarFields;
};

export type SidebarTitleSize = "normal" | "small" | "extraSmall";

const withField = (list: SidebarList, id: SidebarFieldId, shown: boolean): SidebarList => {
  const { [id]: _, ...others } = list.changes[list.density];
  const starts = SIDEBAR_FIELDS.find((field) => field.id === id)![list.density];
  return {
    ...list,
    changes: {
      ...list.changes,
      [list.density]: shown === starts ? others : { ...others, [id]: shown },
    },
  };
};

/** How the thread list is grouped, how dense it is, how it is ordered and what each row shows. */
export function useSidebarList() {
  const list = useClientSettings((settings) => settings.sidebarList) ?? DEFAULT_SIDEBAR_LIST;
  // Selected, so it keeps its reference and an unrelated render never redraws the rows.
  const fields = useClientSettings(selectFields);
  const titleSize: SidebarTitleSize = fields.extraSmall
    ? "extraSmall"
    : fields.small
      ? "small"
      : "normal";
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
        threadsByRecency: view.threadsByRecency === true,
        // A view of another grouping has no say in the headings.
        labelHeadings: view.group === "label" ? view.labelHeadings : current.labelHeadings,
        changes: { ...current.changes, [view.density]: view.fields },
      })),
    isChanged: (id: SidebarFieldId) =>
      fields[id] !== SIDEBAR_FIELDS.find((field) => field.id === id)![list.density],
    setField: (id: SidebarFieldId, shown: boolean) =>
      setList((current) => withField(current, id, shown)),
    titleSize,
    setTitleSize: (size: SidebarTitleSize) =>
      setList((current) =>
        withField(
          withField(current, "small", size === "small"),
          "extraSmall",
          size === "extraSmall",
        ),
      ),
    resetFields: () =>
      setList((current) => ({
        ...current,
        changes: { ...current.changes, [current.density]: {} },
      })),
  };
}
