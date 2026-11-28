import {
  connectionRouteKind,
  connectionRoutes,
  routeHttpBaseUrl,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";

export function tailnetPairingPage(entry: ConnectionCatalogEntry): string | null {
  for (const route of connectionRoutes(entry)) {
    if (connectionRouteKind(route) !== "tailnet") continue;
    const address = routeHttpBaseUrl(route);
    // The server checks the phone's Tailscale identity on the direct HTTP socket.
    if (address?.startsWith("http://")) {
      return new URL("/tailnet", new URL(address).origin).href;
    }
  }
  return null;
}
