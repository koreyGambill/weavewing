import type { SidebarSortScope } from "./sortSidebar.logic";

type SortSidebar = (scope: SidebarSortScope) => void;

let registeredSort: SortSidebar | null = null;

/** Lets the command palette sort the list, while one that can be sorted is mounted. */
export function registerSidebarSort(sort: SortSidebar): () => void {
  registeredSort = sort;
  return () => {
    if (registeredSort === sort) registeredSort = null;
  };
}

export const sidebarSort = () => registeredSort;
