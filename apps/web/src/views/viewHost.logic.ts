import type { ViewDefinition, ViewHost, ViewLayout } from "./viewRegistry";

/** The hosts that render a view's body: its `hosts`, or else the side panel and tiles. */
export function viewHosts(definition: Pick<ViewDefinition, "hosts">): ReadonlyArray<ViewHost> {
  return definition.hosts ?? ["panel", "tile"];
}

export function viewSupportsHost(
  definition: Pick<ViewDefinition, "hosts">,
  host: ViewHost,
): boolean {
  return viewHosts(definition).includes(host);
}

/** The layout a host gives a view at its width: compact when narrower than its `minWidthPx`. */
export function resolveHostedViewLayout(
  definition: Pick<ViewDefinition, "minWidthPx">,
  host: { readonly layout: ViewLayout; readonly width: number },
): ViewLayout {
  return host.width < definition.minWidthPx ? "compact" : host.layout;
}
