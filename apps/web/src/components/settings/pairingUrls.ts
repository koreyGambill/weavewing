import { buildHostedPairingUrl } from "../../hostedPairing";
import { setPairingTokenOnUrl } from "@weave/shared/remote";

/** With a tailcat address, a desktop or iOS app that cannot reach `endpointUrl` pairs through tailcat. */
export function resolveDesktopPairingUrl(
  endpointUrl: string,
  credential: string,
  tailcatAddress?: string,
): string {
  const url = new URL(endpointUrl);
  url.pathname = "/pair";
  return setPairingTokenOnUrl(url, credential, tailcatAddress).toString();
}

export function resolveHostedPairingUrl(endpointUrl: string, credential: string): string | null {
  const url = new URL(endpointUrl);
  if (url.protocol !== "https:") {
    return null;
  }

  return buildHostedPairingUrl({
    host: endpointUrl,
    token: credential,
  });
}
