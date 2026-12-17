/**
 * The primary tab list that switches a view between its tabs, as Work, Library and Context use.
 * It is a compact card as wide as its tabs and wraps onto more rows in a narrow host; never
 * stretch its tabs to fill the row.
 */
export const VIEW_TAB_LIST_CLASS =
  "flex w-fit max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-border/70 bg-muted/45 p-0.5";

/** A primary tab inside `VIEW_TAB_LIST_CLASS`; the selected tab is raised and ringed in primary. */
export const VIEW_TAB_CLASS =
  "inline-flex h-7 min-w-0 cursor-pointer [-webkit-app-region:no-drag] select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 font-medium text-muted-foreground text-xs outline-none transition-colors hover:bg-background/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-active:bg-background data-active:text-foreground data-active:shadow-xs/10 data-active:ring-1 data-active:ring-primary/40 data-active:ring-inset data-disabled:pointer-events-none data-disabled:opacity-64 dark:hover:bg-input/40 dark:data-active:bg-input pointer-coarse:min-h-9 [&_svg]:size-3.5 [&_svg]:shrink-0";

/**
 * A secondary tab list under a primary one, with no card so it reads a level below and leaves its
 * row for the search and filters that act on it. Give each tab `NESTED_TAB_CLASS` and any count a
 * `NESTED_TAB_COUNT_CLASS` span.
 */
export const NESTED_TAB_LIST_CLASS = "flex min-w-0 items-center gap-0.5";

/** A secondary tab inside `NESTED_TAB_LIST_CLASS`; the selected tab is a quiet outlined fill. */
export const NESTED_TAB_CLASS =
  "inline-flex h-6 shrink-0 cursor-pointer [-webkit-app-region:no-drag] select-none items-center gap-1 whitespace-nowrap rounded-md px-2 text-muted-foreground text-xs outline-none transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-active:bg-accent data-active:text-foreground data-active:ring-1 data-active:ring-border data-active:ring-inset data-disabled:pointer-events-none data-disabled:opacity-64 pointer-coarse:min-h-8 [&_svg]:size-3.5 [&_svg]:shrink-0";

/** A count beside a nested tab's label. */
export const NESTED_TAB_COUNT_CLASS = "tabular-nums text-muted-foreground";
